import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { databaseUrl, TENANT_SLUG, type Environment } from './config'
import { hashClientKey } from './client-door'
import type { Manifest } from './manifest'
/**
 * Las claves de la entrada de clientes, del lado del operador del servidor: `node server.cjs client-key …`, con el rol
 * propietario (`DATABASE_OWNER_URL`), como `migrate`. El rol de ejecución solo las lee.
 *
 *   client-key create --tenant <instancia> --company <empresa> --caller <quién llama> [--verifies phone]
 *                                una clave nueva para esa empresa; se enseña esta vez y no más
 *   client-key list              las claves que hay: id, instancia, empresa, quién llama, si puede afirmar teléfonos y alta
 *                                (nunca la clave)
 *   client-key revoke --id <id>  la retira: desde ese momento, 401
 *
 * `--caller` es el nombre del conector (`muse`, `whatsapp`): sirve para saber cuál retirar. `--verifies phone` es solo
 * para el conector que comprueba de verdad de quién es el teléfono: con esa clave, la entrada le cree.
 *
 * La clave son 32 bytes aleatorios en base64url. En la base solo queda su huella SHA-256; su `id` son las 12 primeras
 * cifras hexadecimales de esa huella, que no sirven para entrar. Una línea JSON por orden; código 0 si fue bien.
 */
export interface ClientKeyRow { id: string; tenant: string; company: string; caller: string | null; verifies_phone: boolean; created_at: string }
export interface NewClientKey { tenant: string; company: string; caller: string; verifiesPhone?: boolean }
const COMPANY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const CALLER = /^[a-z0-9][a-z0-9-]{0,39}$/
const KEY_ID = /^[0-9a-f]{12}$/
const keyId = (hash: Buffer) => hash.toString('hex').slice(0, 12)

async function withOwner<T>(ownerUrl: string, schema: string, work: (client: pg.Client, table: string) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl, application_name: 'module-client-key' })
  client.on('error', () => {})
  await client.connect()
  try {
    const table = `${client.escapeIdentifier(schema)}.base_client_keys`
    const exists = await client.query<{ ref: string | null }>('SELECT to_regclass($1) AS ref', [table])
    if (!exists.rows[0].ref) throw new ClientKeyError('not_migrated', 'Faltan las tablas de la base: aplica antes las migraciones (node server.cjs migrate)')
    return await work(client, table)
  } finally {
    await client.end().catch(() => {})
  }
}
export class ClientKeyError extends Error {
  constructor(readonly reason: 'usage' | 'not_migrated' | 'not_found', message: string) { super(message) }
}

/** Una clave nueva para una empresa de una instancia. Devuelve la clave (la única vez) y su id. */
export async function createClientKey(ownerUrl: string, schema: string, { tenant, company, caller, verifiesPhone = false }: NewClientKey): Promise<{ id: string; key: string }> {
  if (!TENANT_SLUG.test(tenant)) throw new ClientKeyError('usage', '--tenant es el slug de la instancia (minúsculas, cifras y guiones)')
  if (!COMPANY.test(company)) throw new ClientKeyError('usage', '--company es el id de la empresa en Pimia (letras, cifras, _ . -; 64 como mucho)')
  if (!CALLER.test(caller)) throw new ClientKeyError('usage', '--caller es el nombre de quien llama (minúsculas, cifras y guiones; 40 como mucho)')
  const key = randomBytes(32).toString('base64url'), hash = hashClientKey(key)
  await withOwner(ownerUrl, schema, (client, table) => client.query(`INSERT INTO ${table}(key_hash, tenant_id, company_id, caller, verifies_phone) VALUES ($1, $2, $3, $4, $5)`, [hash, tenant, company, caller, verifiesPhone]))
  return { id: keyId(hash), key }
}

export async function listClientKeys(ownerUrl: string, schema: string): Promise<ClientKeyRow[]> {
  return withOwner(ownerUrl, schema, async (client, table) => {
    const { rows } = await client.query<{ key_hash: Buffer; tenant_id: string; company_id: string; caller: string | null; verifies_phone: boolean; created_at: Date }>(`SELECT key_hash, tenant_id, company_id, caller, verifies_phone, created_at FROM ${table} ORDER BY created_at, key_hash`)
    return rows.map(row => ({ id: keyId(row.key_hash), tenant: row.tenant_id, company: row.company_id, caller: row.caller, verifies_phone: row.verifies_phone, created_at: row.created_at.toISOString() }))
  })
}

/** Retira la clave de ese id. Si no hay ninguna (o el id fuera ambiguo), no retira nada. */
export async function revokeClientKey(ownerUrl: string, schema: string, id: string): Promise<{ tenant: string; company: string }> {
  if (!KEY_ID.test(id)) throw new ClientKeyError('usage', '--id son las 12 cifras hexadecimales que da client-key list')
  return withOwner(ownerUrl, schema, async (client, table) => {
    await client.query('BEGIN')
    try {
      const { rows } = await client.query<{ tenant_id: string; company_id: string }>(`DELETE FROM ${table} WHERE left(encode(key_hash, 'hex'), 12) = $1 RETURNING tenant_id, company_id`, [id])
      if (rows.length !== 1) throw new ClientKeyError('not_found', 'No hay una clave con ese id')
      await client.query('COMMIT')
      return { tenant: rows[0].tenant_id, company: rows[0].company_id }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    }
  })
}

/** `client-key …`: una línea JSON con el resultado. Nunca escribe la dirección de la base. */
export async function runClientKeyCommand(manifest: Manifest, env: Environment, enabled: boolean, args: readonly string[]): Promise<number> {
  const line = (data: Record<string, unknown>) => console.log(JSON.stringify({ step: 'client_key', ...data }))
  const [action, ...rest] = args
  if (!enabled) {
    line({ status: 'error', reason: 'no_client_door', message: 'Este módulo no declara consultas para clientes (clientDoor en startModule): no tiene entrada de clientes' })
    return 1
  }
  const options: Record<string, string> = {}
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i], value = rest[i + 1]
    if (!/^--(tenant|company|caller|verifies|id)$/.test(flag) || value === undefined || value.startsWith('--')) options.invalid = flag
    else options[flag.slice(2)] = value
  }
  const usage = () => {
    line({ status: 'error', reason: 'usage', message: 'Uso: client-key create --tenant <instancia> --company <empresa> --caller <quién llama> [--verifies phone] | client-key list | client-key revoke --id <id>' })
    return 2
  }
  if (options.invalid !== undefined) return usage()
  let ownerUrl: string
  try { ownerUrl = databaseUrl({ DATABASE_URL: env.DATABASE_OWNER_URL }) } catch {
    line({ status: 'error', reason: 'configuration', message: 'Falta DATABASE_OWNER_URL' })
    return 1
  }
  try {
    if (action === 'create' && options.tenant && options.company && options.caller && !options.id && [undefined, 'phone'].includes(options.verifies)) {
      const { tenant, company, caller } = options, verifiesPhone = options.verifies === 'phone'
      const { id, key } = await createClientKey(ownerUrl, manifest.schema, { tenant, company, caller, verifiesPhone })
      line({ status: 'ok', action, id, tenant, company, caller, verifies_phone: verifiesPhone, key, message: 'Guarda la clave ahora: no se vuelve a enseñar. En la base solo queda su huella.' })
    } else if (action === 'list' && !Object.keys(options).length) {
      line({ status: 'ok', action, keys: await listClientKeys(ownerUrl, manifest.schema) })
    } else if (action === 'revoke' && options.id && Object.keys(options).length === 1) {
      line({ status: 'ok', action, id: options.id, ...await revokeClientKey(ownerUrl, manifest.schema, options.id) })
    } else {
      return usage()
    }
    return 0
  } catch (error) {
    if (error instanceof ClientKeyError) {
      line({ status: 'error', reason: error.reason, message: error.message })
      return error.reason === 'usage' ? 2 : 1
    }
    line({ status: 'error', reason: 'database', message: 'No se pudo conectar con la base o guardar el cambio' })
    return 1
  }
}
