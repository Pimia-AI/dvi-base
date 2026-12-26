/**
 * Nueva: actualizar un módulo que ya tenía migraciones aplicadas a una versión con entrada de clientes, y volver
 * atrás. La «imagen anterior» es el mismo módulo compilado con la base de `main` antes de este cambio (el commit
 * `PREVIOUS_BASE`, sacado con `git archive`), como bundle de producción y corriendo con `node`, como en su imagen.
 *
 * 1. La versión anterior migra y está lista. 2. La nueva migra encima: aplica las migraciones de la base en su propio
 * historial y deja el del módulo como estaba. 3. La anterior sigue lista sobre la base ya actualizada y dice la misma
 * versión. 4. Si al volver atrás se pasa su `migrate` (concede INSERT y UPDATE en todo el esquema), el rol de
 * ejecución sigue sin poder escribir las tablas de la base, y la nueva vuelve a estar lista.
 */
import { test, before, after } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'
import { buildBundle } from '../src/build'
import { server, unusedPort, live, assert, MIGRATIONS_DIR, type Instance } from '../tests/bundle-process'

const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
assert.ok(ownerUrl && runtimeUrl, 'Ejecuta con `npm run test:db`')
/** `main` justo antes de la entrada de clientes. */
const PREVIOUS_BASE = '42f0dd5bec41a27200d1ae73eba7a2ea5ca5f293'
const REPO = resolve(import.meta.dirname, '..', '..', '..')
const COMMIT = 'f'.repeat(40), SCHEMA = 'upgrade_probe'
const root = mkdtempSync(join(tmpdir(), 'dvi-door-upgrade-'))
const OLD = join(root, 'old', 'server.cjs'), NEW = join(root, 'new', 'server.cjs')
let env: Record<string, string | undefined> = {}

/** El mismo módulo (sus migraciones: las del módulo de ejemplo) contra una base u otra; el nuevo declara una consulta. */
const entry = (base: string, door: boolean) => `import { readManifest, startModule } from ${JSON.stringify(base)}
const manifest = readManifest({ owner: 'dvi-base', key: 'upgrade-probe', name: 'Prueba de actualización', schema: '${SCHEMA}' })
startModule({ manifest, routes: [], handlers: {}${door ? `, clientDoor: { queries: [{ name: '${SCHEMA}_status', audience: 'anyone', description: 'Whether the app is connected.', run: async () => ({ connected: true }) }] }` : ''} })
`

before(async () => {
  const exists = spawnSync('git', ['-C', REPO, 'cat-file', '-e', `${PREVIOUS_BASE}^{commit}`])
  assert.equal(exists.status, 0, `Falta el commit ${PREVIOUS_BASE} (la base anterior): hace falta el historial completo (git fetch --unshallow)`)
  // La base anterior, tal cual estaba, con los paquetes de este repo (`pg`) a mano.
  const oldDir = join(root, 'old')
  mkdirSync(oldDir, { recursive: true })
  const archive = spawnSync('sh', ['-c', `git -C "${REPO}" archive ${PREVIOUS_BASE} packages/module/src | tar -x -C "${oldDir}"`], { encoding: 'utf8' })
  assert.equal(archive.status, 0, archive.stderr)
  symlinkSync(join(REPO, 'node_modules'), join(oldDir, 'node_modules'), 'dir')
  writeFileSync(join(oldDir, 'entry.ts'), entry('./packages/module/src/index.ts', false))
  mkdirSync(join(root, 'new'))
  writeFileSync(join(root, 'new', 'entry.ts'), entry(join(REPO, 'packages', 'module', 'src', 'index.ts'), true))
  await Promise.all([buildBundle(join(oldDir, 'entry.ts'), OLD, 'production'), buildBundle(join(root, 'new', 'entry.ts'), NEW, 'production')])
  // De verdad dos bases distintas: la anterior no sabe nada de la entrada de clientes.
  assert.ok(!readFileSync(OLD, 'utf8').includes('base_client_keys')); assert.ok(readFileSync(NEW, 'utf8').includes('base_client_keys'))
  env = { PATH: process.env.PATH, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', BUILD_REVISION: COMMIT,
    PIMIA_BASE_URL: 'https://{tenant}.pimia.test.invalid', DATABASE_URL: runtimeUrl, MIGRATIONS_DIR }
})
after(() => rmSync(root, { recursive: true, force: true }))

const migrateWith = (bundle: string) => {
  const result = spawnSync(process.execPath, [bundle, 'migrate'], { env: { ...env, DATABASE_OWNER_URL: ownerUrl } as NodeJS.ProcessEnv, encoding: 'utf8' })
  return { code: result.status, lines: result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), output: result.stdout + result.stderr }
}
/** Arranca una versión, lee `/readyz` y `/api/version`, y la para. */
async function observe(bundle: string): Promise<{ ready: number; version: unknown }> {
  const port = await unusedPort()
  const instance: Instance = server({ ...env, PORT: String(port) }, bundle)
  try {
    assert.equal(await live(port), true, instance.output())
    const ready = await fetch(`http://127.0.0.1:${port}/readyz`)
    const version = await fetch(`http://127.0.0.1:${port}/api/version`)
    return { ready: ready.status, version: await version.json() }
  } finally { await instance.stop() }
}
async function sql<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []) {
  const client = new pg.Client({ connectionString: url, options: `-c search_path=${SCHEMA}` })
  await client.connect()
  try { return await client.query<T>(text, params) } finally { await client.end() }
}
const VERSION = { module: 'upgrade-probe', commit: COMMIT, migrations: [{ version: 1, name: 'notes' }] }

test('una base con el módulo ya migrado se actualiza bien, y la imagen anterior sigue lista sobre ella', { timeout: 120_000 }, async () => {
  // 1. La versión anterior, como estaba: migra su 0001, guarda datos y está lista.
  const old = migrateWith(OLD)
  assert.equal(old.code, 0, old.output)
  assert.deepEqual(old.lines, [{ step: 'migrations', status: 'ok', schema: SCHEMA, applied: ['0001_notes'], already_applied: 0 }])
  await sql(ownerUrl, "INSERT INTO notes(tenant_id, company_id, id, title, created_by) VALUES ('demo', '1', '00000000-0000-4000-8000-000000000001', 'Antes de actualizar', '7')")
  assert.deepEqual(await observe(OLD), { ready: 200, version: VERSION })
  // Una versión nueva arrancada antes de migrar no está lista: le faltan las migraciones de la base.
  assert.equal((await observe(NEW)).ready, 503)

  // 2. La nueva migra encima: las de la base, en su historial; las del módulo, ya aplicadas.
  const upgraded = migrateWith(NEW)
  assert.equal(upgraded.code, 0, upgraded.output)
  assert.deepEqual(upgraded.lines, [
    { step: 'base_migrations', status: 'ok', schema: SCHEMA, applied: ['0001_client_keys'], already_applied: 0 },
    { step: 'migrations', status: 'ok', schema: SCHEMA, applied: [], already_applied: 1 },
  ])
  assert.deepEqual((await sql(ownerUrl, 'SELECT version, name FROM migrations ORDER BY version')).rows, [{ version: 1, name: 'notes' }])
  assert.deepEqual((await sql(ownerUrl, 'SELECT version, name FROM base_migrations ORDER BY version')).rows, [{ version: 1, name: 'client_keys' }])
  assert.deepEqual((await sql(ownerUrl, 'SELECT title FROM notes')).rows, [{ title: 'Antes de actualizar' }])
  // /api/version de la nueva dice lo mismo que la anterior (el DVI lo lee).
  assert.deepEqual(await observe(NEW), { ready: 200, version: VERSION })

  // 3. Volver atrás: la imagen anterior, sobre la base ya actualizada, sigue lista y dice la misma versión.
  assert.deepEqual(await observe(OLD), { ready: 200, version: VERSION })

  // 4. Y si se pasa su migrate al volver atrás: no falla, no aplica nada…
  const rollback = migrateWith(OLD)
  assert.equal(rollback.code, 0, rollback.output)
  assert.deepEqual(rollback.lines, [{ step: 'migrations', status: 'ok', schema: SCHEMA, applied: [], already_applied: 1 }])
  assert.deepEqual(await observe(OLD), { ready: 200, version: VERSION })
  // …y aunque conceda INSERT y UPDATE en todo el esquema, el rol de ejecución sigue sin poder escribir las tablas de la base.
  const granted = await sql<{ insert: boolean; update: boolean }>(ownerUrl, `SELECT has_table_privilege($1, 'upgrade_probe.base_client_keys', 'INSERT') AS insert, has_table_privilege($1, 'upgrade_probe.base_client_keys', 'UPDATE') AS update`, [decodeURIComponent(new URL(runtimeUrl).username)])
  assert.deepEqual(granted.rows, [{ insert: true, update: true }], 'el migrador anterior los concede')
  await sql(ownerUrl, "INSERT INTO base_client_keys(key_hash, tenant_id, company_id) VALUES (sha256('fixture'::bytea), 'demo', '1')")
  for (const text of ["INSERT INTO base_client_keys(key_hash, tenant_id, company_id) VALUES (sha256('mine'::bytea), 'demo', '1')",
    "INSERT INTO base_migrations(version, name, checksum, duration_ms) VALUES (9, 'x', repeat('a', 64), 0)"]) {
    await assert.rejects(sql(runtimeUrl, text), (e: unknown) => (e as { code?: string }).code === '42501', text)
  }
  assert.equal((await sql(runtimeUrl, "UPDATE base_client_keys SET company_id = '2'")).rowCount, 0)
  assert.equal((await sql(runtimeUrl, "UPDATE base_migrations SET name = 'x'")).rowCount, 0)
  assert.deepEqual((await sql(ownerUrl, 'SELECT tenant_id, company_id FROM base_client_keys')).rows, [{ tenant_id: 'demo', company_id: '1' }])

  // 5. Volver a la nueva: lista, y su migrate retira otra vez esos permisos.
  assert.equal((await observe(NEW)).ready, 200)
  assert.equal(migrateWith(NEW).code, 0)
  const revoked = await sql<{ insert: boolean }>(ownerUrl, `SELECT has_table_privilege($1, 'upgrade_probe.base_client_keys', 'INSERT') AS insert`, [decodeURIComponent(new URL(runtimeUrl).username)])
  assert.deepEqual(revoked.rows, [{ insert: false }])
})
