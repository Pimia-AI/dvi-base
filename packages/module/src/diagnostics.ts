import pg from 'pg'
import { json, jsonError } from './http'
import { BASE_HISTORY, checkHistory, readApplied, type AppliedMigration, type Migration } from './migrations'
import type { Handler } from './server'
import type { Manifest } from './manifest'
/**
 * `/readyz` y `/api/version`: lo que el DVI y el `HEALTHCHECK` observan. `/readyz` conserva el nombre del de una vertical anterior
 * en producción, pero en vez de mirar columnas de tablas clínicas comprueba que la base
 * contesta con el rol de ejecución y que el historial de migraciones coincide con las migraciones del módulo (versiones,
 * nombres y checksums); detrás solo admite las de una versión más nueva marcadas como «solo añade» (`migrations.ts`), para
 * poder volver atrás. En una transacción de solo lectura, con tiempos de 1,5 s, y sin detalles
 * en la respuesta.
 *
 * `/api/version` dice qué corre: `{module, commit, migrations: [{version, name}]}`, con las migraciones leídas del
 * historial (lo aplicado, no lo que hay en la carpeta). `commit` es `BUILD_REVISION` si es un SHA de 40 cifras.
 *
 * Con migraciones de la base (`baseMigrations`, hoy si el módulo tiene entrada de clientes), `/readyz` comprueba
 * además que su historial (`base_migrations`) empieza exactamente por ellas; las posteriores, de una base más nueva, se
 * toleran, para poder volver atrás. `/api/version` no las enumera: dice lo mismo que antes y lo lee el DVI.
 */
export interface DiagnosticsOptions {
  key: string
  schema: string
  migrations: readonly Migration[]
  /** Las migraciones de la base que necesita esta versión, si las necesita. */
  baseMigrations?: readonly Migration[]
  /** Se lee en cada petición: un cambio de configuración no exige reconstruir los handlers. */
  databaseUrl: () => string
  commit?: string
}

type Applied = AppliedMigration[] | null

async function withHistory<T>(options: DiagnosticsOptions, read: (applied: Applied, base: Applied) => T, withBase = false): Promise<T> {
  const client = new pg.Client({ connectionString: options.databaseUrl(), connectionTimeoutMillis: 1500, query_timeout: 1500, statement_timeout: 1500, application_name: 'module-readyz' })
  client.on('error', () => {})
  try {
    await client.connect()
    await client.query('BEGIN READ ONLY')
    const applied = await readApplied(client, options.schema)
    const base = withBase ? await readApplied(client, options.schema, BASE_HISTORY) : null
    await client.query('COMMIT')
    return read(applied, base)
  } finally {
    await client.end().catch(() => {})
  }
}

/** El commit de la imagen, si es un SHA de 40 cifras. */
const readCommit = (revision?: string) => revision && /^[0-9a-f]{40}$/.test(revision) ? revision : null

export function createDiagnostics(options: DiagnosticsOptions): { readyz: { GET: Handler }; version: { GET: Handler } } {
  const commit = readCommit(options.commit)
  return {
    readyz: {
      GET: async () => {
        try {
          await withHistory(options, (applied, base) => {
            if (!applied || applied.length < options.migrations.length) throw new Error('Migraciones pendientes')
            checkHistory(applied, options.migrations)
            const needed = options.baseMigrations
            if (needed) {
              if (!base || base.length < needed.length) throw new Error('Migraciones de la base pendientes')
              checkHistory(base.slice(0, needed.length), needed)
            }
          }, Boolean(options.baseMigrations))
          return json({ status: 'ready' })
        } catch {
          return json({ status: 'unavailable' }, 503, { 'Retry-After': '5' })
        }
      },
    },
    version: {
      GET: async () => {
        try {
          const migrations = await withHistory(options, applied => (applied ?? []).map(({ version, name }) => ({ version, name })))
          return json({ module: options.key, commit, migrations })
        } catch {
          return jsonError(503, 'unavailable', 'El módulo no está disponible ahora mismo.')
        }
      },
    },
  }
}

/**
 * `/.well-known/pimia-module`: qué módulo responde en esta dirección y qué versión, `{module: "owner/key", commit}`.
 * `module` es la misma audiencia del token de módulo; `commit`, el de la imagen (`BUILD_REVISION`), o `null` si no lo
 * lleva. Es pública: Pimia ERP la lee antes de publicar una versión con la vertical en producción, para no mandar a las
 * personas de los clientes a una dirección que no es la del módulo ni a una versión que no está instalada. No toca la
 * base ni pide token.
 */
export function createIdentity(manifest: Pick<Manifest, 'owner' | 'key'>, revision?: string): { GET: Handler } {
  const identity = { module: `${manifest.owner}/${manifest.key}`, commit: readCommit(revision) }
  return { GET: async () => json(identity) }
}

/** Sin diagnóstico configurado (un servidor de pruebas sin base): no está listo, y no dice versión ni qué módulo es. */
export const NO_DIAGNOSTICS: { readyz: { GET: Handler }; version: { GET: Handler }; session: { GET: Handler }; moduleIdentity: { GET: Handler } } = {
  readyz: { GET: async () => json({ status: 'unavailable' }, 503, { 'Retry-After': '5' }) },
  version: { GET: async () => jsonError(503, 'unavailable', 'El módulo no está disponible ahora mismo.') },
  session: { GET: async () => jsonError(503, 'unavailable', 'El módulo no está disponible ahora mismo.') },
  moduleIdentity: { GET: async () => jsonError(503, 'unavailable', 'El módulo no está disponible ahora mismo.') },
}
