/**
 * Nueva: la entrada de clientes contra un PostgreSQL de verdad, con el rol propietario y el de ejecución separados.
 * Un módulo de prueba (`door_cases`) con las tres clases de consulta, sobre un servidor del módulo real: la clave y su
 * ámbito, quién pregunta (con la búsqueda de candidatos en SQL), que las consultas solo leen, lo que puede el rol de
 * ejecución y `/readyz` con las migraciones de la base. Los teléfonos son del rango reservado para ficción
 * (+44 7700 900xxx).
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { BASE_MIGRATIONS } from '../src/base-migrations'
import { createClientDoor, type ClientDoor } from '../src/client-door'
import { createClientKey, listClientKeys, revokeClientKey, ClientKeyError } from '../src/client-keys'
import { createDiagnostics } from '../src/diagnostics'
import { migrate, readMigrations, sha256, MigrationError, type Migration } from '../src/migrations'
import { createModuleServer } from '../src/server'

const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
assert.ok(ownerUrl && runtimeUrl, 'Ejecuta con `npm run test:db`')
const runtimeRole = decodeURIComponent(new URL(runtimeUrl).username)
const SCHEMA = 'door_cases'
const CONNECTION = `muse:${'a1'.repeat(16)}`, OTHER_CONNECTION = `muse:${'b2'.repeat(16)}`
const root = mkdtempSync(join(tmpdir(), 'dvi-door-'))
const folder = (name: string, files: Record<string, string>) => {
  const dir = join(root, name)
  mkdirSync(dir)
  for (const [file, sql] of Object.entries(files)) writeFileSync(join(dir, file), sql)
  return dir
}
const DOMAIN_SQL = `CREATE TABLE customers (tenant_id text NOT NULL, company_id text NOT NULL, ref text NOT NULL, phone text, PRIMARY KEY (tenant_id, company_id, ref));
CREATE TABLE products (tenant_id text NOT NULL, company_id text NOT NULL, name text NOT NULL, PRIMARY KEY (tenant_id, company_id, name));
CREATE TABLE requests (tenant_id text NOT NULL, company_id text NOT NULL, connection text NOT NULL, summary text NOT NULL);
CREATE TABLE orders (tenant_id text NOT NULL, company_id text NOT NULL, customer_ref text NOT NULL, item text NOT NULL);`
const migrations = readMigrations(folder('domain', { '0001_domain.sql': DOMAIN_SQL }))

async function sql<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<pg.QueryResult<T>> {
  const client = new pg.Client({ connectionString: url, options: `-c search_path=${SCHEMA}` })
  await client.connect()
  try { return await client.query<T>(text, params) } finally { await client.end() }
}

/** Las consultas del módulo de prueba: cada una filtra por el ámbito que le da la base, como pide `AGENTS.md`. */
const door: ClientDoor = {
  queries: [
    { name: 'door_cases_products', audience: 'anyone', description: 'The products of the business.', run: async ({ db, scope }) => {
      const { rows } = await db.query<{ name: string }>('SELECT name FROM products WHERE tenant_id = $1 AND company_id = $2 ORDER BY name', [scope.tenantId, scope.companyId])
      return { products: rows.map(row => row.name) }
    } },
    { name: 'door_cases_my_requests', audience: 'connection', description: 'What this connection asked for before.', run: async ({ db, scope, connection }) => {
      const { rows } = await db.query<{ summary: string }>('SELECT summary FROM requests WHERE tenant_id = $1 AND company_id = $2 AND connection = $3 ORDER BY summary', [scope.tenantId, scope.companyId, connection])
      return { requests: rows.map(row => row.summary) }
    } },
    { name: 'door_cases_my_orders', audience: 'customer', description: 'The orders the business has for this customer.', run: async ({ db, scope, customer }) => {
      const { rows } = await db.query<{ item: string }>('SELECT item FROM orders WHERE tenant_id = $1 AND company_id = $2 AND customer_ref = $3 ORDER BY item', [scope.tenantId, scope.companyId, customer])
      return { customer, orders: rows.map(row => row.item) }
    } },
    { name: 'door_cases_sneaky_write', audience: 'anyone', description: 'Tries to write.', run: async ({ db, scope }) => {
      await db.query("INSERT INTO products VALUES ($1, $2, 'written by a query')", [scope.tenantId, scope.companyId])
      return { written: true }
    } },
  ],
  // Los que acaban en las mismas seis cifras; la comparación exacta la hace la base.
  customerCandidates: async ({ db, scope, lastDigits }) => (await db.query<{ ref: string; phone: string | null }>(
    "SELECT ref, phone FROM customers WHERE tenant_id = $1 AND company_id = $2 AND regexp_replace(phone, '[^0-9]', '', 'g') LIKE '%' || $3",
    [scope.tenantId, scope.companyId, lastDigits])).rows,
}

/** El pool del rol de ejecución, con cada sentencia anotada: para ver qué se consultó en cada petición. */
const statements: string[] = []
const realPool = new pg.Pool({ connectionString: runtimeUrl, max: 3, options: `-c search_path=${SCHEMA}` })
const spyPool = {
  query: (text: string, params?: unknown[]) => { statements.push(text); return realPool.query(text, params) },
  connect: async () => { statements.push('connect'); return realPool.connect() },
} as unknown as pg.Pool
let server: Server, baseUrl = ''
const keys: Record<string, { id: string; key: string }> = {}

before(async () => {
  const result = await migrate({ ownerUrl, runtimeRole, schema: SCHEMA, migrations, baseMigrations: BASE_MIGRATIONS })
  assert.deepEqual(result.base?.applied.map(m => m.name), ['client_keys', 'client_key_callers', 'client_proposals', 'client_proposal_answer_turn'])
  await sql(ownerUrl, `INSERT INTO customers VALUES
    ('demo', '1', 'c-one', '+44 7700 900123'), ('demo', '1', 'c-twin-a', '+447700900200'), ('demo', '1', 'c-twin-b', '0044 7700 900 200'),
    ('demo', '1', 'c-other-country', '+34 7700 900300'), ('demo', '1', 'c-local', '07700 900400'), ('demo', '1', 'c-none', NULL),
    ('demo', '2', 'c-two', '+44 7700 900500')`)
  await sql(ownerUrl, `INSERT INTO products VALUES ('demo', '1', 'brush'), ('demo', '1', 'paint'), ('demo', '2', 'other company product'), ('other', '1', 'other tenant product')`)
  await sql(ownerUrl, `INSERT INTO requests VALUES ('demo', '1', '${CONNECTION}', 'quote for a door'), ('demo', '1', '${OTHER_CONNECTION}', 'someone else'), ('demo', '2', '${CONNECTION}', 'same connection, other company')`)
  await sql(ownerUrl, `INSERT INTO orders VALUES ('demo', '1', 'c-one', 'order A'), ('demo', '1', 'c-twin-a', 'twin order'), ('demo', '2', 'c-two', 'company two order'), ('demo', '2', 'c-one', 'same ref, other company')`)
  // Las dos primeras, de un conector que comprueba el teléfono; la de Muse, no.
  keys.one = await createClientKey(ownerUrl, SCHEMA, { tenant: 'demo', company: '1', caller: 'whatsapp', verifiesPhone: true })
  keys.two = await createClientKey(ownerUrl, SCHEMA, { tenant: 'demo', company: '2', caller: 'whatsapp', verifiesPhone: true })
  keys.muse = await createClientKey(ownerUrl, SCHEMA, { tenant: 'demo', company: '1', caller: 'muse' })
  keys.retired = await createClientKey(ownerUrl, SCHEMA, { tenant: 'demo', company: '1', caller: 'muse' })
  server = createModuleServer({ routes: [], handlers: {} }, { clientDoor: createClientDoor(door, { schema: SCHEMA, database: () => spyPool }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(async () => {
  server?.closeAllConnections(); server?.close()
  await realPool.end()
  rmSync(root, { recursive: true, force: true })
})

const MUSE = (connection = CONNECTION) => ({ channel: 'muse', 'contact-verification': 'app_connection', 'contact-address': connection })
const PHONE = (phone: string) => ({ channel: 'whatsapp', 'contact-verification': 'phone', 'contact-phone': phone })
/** Lo que mandará el conector de Muse cuando el teléfono esté demostrado: la conexión de siempre y el teléfono. */
const MUSE_PHONE = (phone: string, connection = CONNECTION) => ({ ...MUSE(connection), 'contact-verification': 'phone', 'contact-phone': phone })
async function ask(key: string | null, headers: Record<string, string>, name: string, args: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { ...(key === null ? {} : { authorization: `Bearer ${key}` }), 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json()
  return { status: response.status, answer: body.result?.structuredContent, body }
}

test('las claves: se enseñan una vez, en la base solo queda la huella, se listan por id y se retiran', async () => {
  assert.match(keys.one.key, /^[A-Za-z0-9_-]{43}$/); assert.match(keys.one.id, /^[0-9a-f]{12}$/)
  assert.equal(keys.one.id, sha256(keys.one.key).slice(0, 12))
  const stored = await sql<{ key_hash: Buffer }>(ownerUrl, 'SELECT key_hash FROM base_client_keys')
  assert.equal(stored.rows.length, 4)
  assert.ok(stored.rows.every(row => row.key_hash.length === 32))
  assert.ok(stored.rows.some(row => row.key_hash.toString('hex') === sha256(keys.one.key)))
  const dump = JSON.stringify((await sql(ownerUrl, 'SELECT * FROM base_client_keys')).rows)
  for (const { key } of Object.values(keys)) assert.ok(!dump.includes(key), 'la clave no está en la base')
  const listed = await listClientKeys(ownerUrl, SCHEMA)
  assert.deepEqual(listed.map(({ created_at: _, ...row }) => row), [
    { id: keys.one.id, tenant: 'demo', company: '1', caller: 'whatsapp', verifies_phone: true }, { id: keys.two.id, tenant: 'demo', company: '2', caller: 'whatsapp', verifies_phone: true },
    { id: keys.muse.id, tenant: 'demo', company: '1', caller: 'muse', verifies_phone: false }, { id: keys.retired.id, tenant: 'demo', company: '1', caller: 'muse', verifies_phone: false },
  ])
  assert.ok(!JSON.stringify(listed).includes(keys.one.key))
  // Antes de retirarla, entra; después, 401.
  assert.equal((await ask(keys.retired.key, MUSE(), 'door_cases_products')).status, 200)
  assert.deepEqual(await revokeClientKey(ownerUrl, SCHEMA, keys.retired.id), { tenant: 'demo', company: '1' })
  await assert.rejects(revokeClientKey(ownerUrl, SCHEMA, keys.retired.id), (e: unknown) => e instanceof ClientKeyError && e.reason === 'not_found')
  await assert.rejects(revokeClientKey(ownerUrl, SCHEMA, 'x'), (e: unknown) => e instanceof ClientKeyError && e.reason === 'usage')
  for (const [tenant, company, caller] of [['Demo', '1', 'muse'], ['demo', '', 'muse'], ['demo', '1 2', 'muse'], ['demo-', '1', 'muse'], ['demo', '1', ''], ['demo', '1', 'Muse'], ['demo', '1', 'x'.repeat(41)]]) {
    await assert.rejects(createClientKey(ownerUrl, SCHEMA, { tenant, company, caller }), (e: unknown) => e instanceof ClientKeyError && e.reason === 'usage', `${tenant}/${company}/${caller}`)
  }
  await assert.rejects(createClientKey(ownerUrl, 'door_none_yet', { tenant: 'demo', company: '1', caller: 'muse' }), (e: unknown) => e instanceof ClientKeyError && e.reason === 'not_migrated')
})

test('clave ausente, falsa o retirada: 401 y no se consulta nada más', async () => {
  for (const [label, key, expected] of [
    ['ausente', null, []], ['sin forma de clave', 'falsa', []],
    ['falsa', 'f'.repeat(43), ['SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1']],
    ['retirada', keys.retired.key, ['SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1']],
  ] as const) {
    for (const [headers, name] of [[PHONE('+447700900123'), 'door_cases_my_orders'], [MUSE(), 'door_cases_my_requests'], [MUSE(), 'door_cases_products']] as const) {
      statements.length = 0
      const reply = await ask(key, headers, name)
      assert.equal(reply.status, 401, label); assert.equal(reply.body.error, 'unauthorized', label)
      assert.deepEqual(statements, expected, `${label}: ni candidatos, ni consulta, ni transacción`)
    }
  }
})

test('la clave de Muse no puede afirmar un teléfono: 403 y no se consulta nada más; con lo suyo, contesta', async () => {
  for (const headers of [PHONE('+447700900123'), MUSE_PHONE('+447700900123')]) {
    for (const name of ['door_cases_my_orders', 'door_cases_my_requests', 'door_cases_products']) {
      statements.length = 0
      const reply = await ask(keys.muse.key, headers, name)
      assert.equal(reply.status, 403, name); assert.equal(reply.body.error, 'phone_not_allowed')
      assert.deepEqual(statements, ['SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1'], name)
    }
  }
  assert.deepEqual((await ask(keys.muse.key, MUSE(), 'door_cases_my_requests')).answer, { requests: ['quote for a door'] })
  assert.deepEqual((await ask(keys.muse.key, MUSE(), 'door_cases_my_orders')).answer, { identified: false })
})

test('la clave de una empresa no ve los datos de otra, ni encuentra a sus clientes', async () => {
  assert.deepEqual((await ask(keys.one.key, MUSE(), 'door_cases_products')).answer, { products: ['brush', 'paint'] })
  assert.deepEqual((await ask(keys.two.key, MUSE(), 'door_cases_products')).answer, { products: ['other company product'] })
  assert.deepEqual((await ask(keys.one.key, MUSE(), 'door_cases_my_requests')).answer, { requests: ['quote for a door'] })
  assert.deepEqual((await ask(keys.two.key, MUSE(), 'door_cases_my_requests')).answer, { requests: ['same connection, other company'] })
  assert.deepEqual((await ask(keys.one.key, PHONE('+447700900123'), 'door_cases_my_orders')).answer, { customer: 'c-one', orders: ['order A'] })
  // El teléfono de un cliente de la empresa 1, con la clave de la 2: no es nadie allí.
  assert.deepEqual((await ask(keys.two.key, PHONE('+447700900123'), 'door_cases_my_orders')).answer, { identified: false })
  assert.deepEqual((await ask(keys.two.key, PHONE('+447700900500'), 'door_cases_my_orders')).answer, { customer: 'c-two', orders: ['company two order'] })
  assert.deepEqual((await ask(keys.one.key, PHONE('+447700900500'), 'door_cases_my_orders')).answer, { identified: false })
})

test('customer con teléfono verificado: un solo cliente, sí; ninguno, dos, mismo final con otro prefijo o guardado sin prefijo, no', async () => {
  assert.deepEqual((await ask(keys.one.key, PHONE('+447700900123'), 'door_cases_my_orders')).answer, { customer: 'c-one', orders: ['order A'] })
  for (const [label, phone] of [['cero', '+447700900999'], ['dos', '+447700900200'], ['mismo final, otro prefijo', '+447700900300'],
    ['mismo final que uno de la empresa, otro prefijo', '+347700900123'], ['guardado sin prefijo', '+447700900400']]) {
    statements.length = 0
    assert.deepEqual((await ask(keys.one.key, PHONE(phone), 'door_cases_my_orders')).answer, { identified: false }, label)
    assert.ok(!statements.some(text => text.includes('FROM orders')), `${label}: la consulta no se ejecuta`)
  }
  // Por una conexión conocida, igual: el cliente es el del teléfono, y la consulta no recibe la conexión.
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900123'), 'door_cases_my_orders')).answer, { customer: 'c-one', orders: ['order A'] })
  // Con app_connection no se identifica al cliente aunque llegue además un Contact-Phone que casaría.
  assert.deepEqual((await ask(keys.one.key, { ...MUSE(), 'contact-phone': '+447700900123' }, 'door_cases_my_orders')).answer, { identified: false })
  // Un teléfono o un nombre en los argumentos no identifican: no están declarados, y es -32602.
  assert.equal((await ask(keys.one.key, MUSE(), 'door_cases_my_orders', { phone: '+447700900123' })).body.error.code, -32602)
})

test('connection, con las cabeceras de Muse: lo de esa conexión, también con el teléfono verificado; sin conexión válida, {identified:false}', async () => {
  assert.deepEqual((await ask(keys.one.key, MUSE(OTHER_CONNECTION), 'door_cases_my_requests')).answer, { requests: ['someone else'] })
  assert.deepEqual((await ask(keys.one.key, MUSE(`muse:${'c3'.repeat(16)}`), 'door_cases_my_requests')).answer, { requests: [] })
  // Demostrar el teléfono no cambia la conexión: la consulta recibe su referencia, no la del cliente, y no se buscan candidatos.
  statements.length = 0
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900123'), 'door_cases_my_requests')).answer, { requests: ['quote for a door'] })
  assert.ok(!statements.some(text => text.includes('FROM customers')), 'sin buscar candidatos')
  // Sin una Contact-Address válida, o sin app_connection ni phone, no hay conexión.
  assert.deepEqual((await ask(keys.one.key, PHONE('+447700900123'), 'door_cases_my_requests')).answer, { identified: false })
  assert.deepEqual((await ask(keys.one.key, { channel: 'muse', 'contact-address': CONNECTION }, 'door_cases_my_requests')).answer, { identified: false })
  assert.deepEqual((await ask(keys.one.key, { ...MUSE(), 'contact-verification': 'self_declared' }, 'door_cases_my_requests')).answer, { identified: false })
})

test('el caso que lo motivó: con un teléfono verificado que no está en la ficha, connection contesta y customer da {identified:false}', async () => {
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900999'), 'door_cases_my_requests')).answer, { requests: ['quote for a door'] })
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900999'), 'door_cases_my_orders')).answer, { identified: false })
  // Y con dos clientes con ese número, lo mismo: la conexión sigue, el cliente no se adivina.
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900200'), 'door_cases_my_requests')).answer, { requests: ['quote for a door'] })
  assert.deepEqual((await ask(keys.one.key, MUSE_PHONE('+447700900200'), 'door_cases_my_orders')).answer, { identified: false })
})

test('las consultas solo leen: una que intenta escribir falla (503) y no queda nada', async () => {
  const reply = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${keys.one.key}`, ...MUSE() },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'door_cases_sneaky_write', arguments: {} } }) })
  assert.equal(reply.status, 503)
  assert.equal((await sql(ownerUrl, "SELECT count(*)::int AS n FROM products WHERE name = 'written by a query'")).rows[0].n, 0)
})

test('el rol de ejecución solo lee las claves y el historial de la base: no puede crear, cambiar ni borrar claves', async () => {
  const runtime = new pg.Client({ connectionString: runtimeUrl, options: `-c search_path=${SCHEMA}` })
  await runtime.connect()
  try {
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM base_client_keys')).rows[0].n, 3)
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM base_migrations')).rows[0].n, BASE_MIGRATIONS.length)
    for (const text of [
      "INSERT INTO base_client_keys(key_hash, tenant_id, company_id) VALUES (sha256('mine'::bytea), 'demo', '1')",
      "UPDATE base_client_keys SET company_id = '2'", 'UPDATE base_client_keys SET verifies_phone = true', 'DELETE FROM base_client_keys', 'TRUNCATE base_client_keys',
      "INSERT INTO base_migrations(version, name, checksum, duration_ms) VALUES (9, 'x', repeat('a', 64), 0)", "UPDATE base_migrations SET name = 'x'", 'DELETE FROM base_migrations',
      'ALTER TABLE base_client_keys DISABLE ROW LEVEL SECURITY', 'DROP POLICY base_client_keys_read ON base_client_keys',
    ]) await assert.rejects(runtime.query(text), (e: unknown) => (e as { code?: string }).code === '42501' || /must be owner/.test((e as Error).message), text)
    // Sus tablas del dominio siguen como antes: lee, inserta y actualiza.
    await runtime.query("INSERT INTO products VALUES ('demo', '9', 'runtime product')")
    await runtime.query("UPDATE products SET name = 'runtime product 2' WHERE company_id = '9'")
  } finally { await runtime.end() }
})

test('/readyz con entrada de clientes comprueba también el historial de la base; /api/version no lo enumera', async () => {
  const diagnostics = (schema: string, base: readonly Migration[] | undefined = BASE_MIGRATIONS) =>
    createDiagnostics({ key: 'door-cases', schema, migrations, baseMigrations: base, databaseUrl: () => runtimeUrl, commit: 'd'.repeat(40) })
  const status = async (schema: string, base?: readonly Migration[]) => (await diagnostics(schema, base).readyz.GET(new Request('http://m/readyz'), {})).status
  assert.equal(await status(SCHEMA), 200)
  assert.deepEqual(await (await diagnostics(SCHEMA).version.GET(new Request('http://m/api/version'), {})).json(), { module: 'door-cases', commit: 'd'.repeat(40), migrations: [{ version: 1, name: 'domain' }] })
  // Un módulo con sus migraciones pero sin las de la base (una versión nueva antes de migrar): no está listo.
  await migrate({ ownerUrl, runtimeRole, schema: 'door_unmigrated', migrations })
  assert.equal(await status('door_unmigrated'), 503)
  // Sin entrada de clientes, /readyz es el de siempre: no mira el historial de la base.
  assert.equal((await createDiagnostics({ key: 'x', schema: 'door_unmigrated', migrations, databaseUrl: () => runtimeUrl }).readyz.GET(new Request('http://m/readyz'), {})).status, 200)
  // Una migración de la base que cambió: no está listo.
  const changed = [{ ...BASE_MIGRATIONS[0], checksum: 'e'.repeat(64) }, ...BASE_MIGRATIONS.slice(1)]
  assert.equal(await status(SCHEMA, changed), 503)
  await assert.rejects(migrate({ ownerUrl, runtimeRole, schema: SCHEMA, migrations, baseMigrations: changed }), (e: unknown) => e instanceof MigrationError && e.reason === 'checksum' && e.history === 'base')
})

test('una base más nueva (con una migración de la base que esta versión no conoce): migrate la tolera y /readyz sigue listo', async () => {
  const schema = 'door_newer'
  const sql2 = 'CREATE TABLE base_future (id int PRIMARY KEY);'
  const newer = [...BASE_MIGRATIONS, { version: 5, name: 'future', file: 'base/0005_future.sql', sql: sql2, checksum: sha256(sql2) }]
  const first = await migrate({ ownerUrl, runtimeRole, schema, migrations, baseMigrations: newer })
  assert.deepEqual(first.base?.applied.map(m => m.version), [1, 2, 3, 4, 5])
  // La versión anterior de la base: no aplica nada, no falla, y su /readyz está listo.
  const older = await migrate({ ownerUrl, runtimeRole, schema, migrations, baseMigrations: BASE_MIGRATIONS })
  assert.deepEqual(older.base, { applied: [], alreadyApplied: 5 }); assert.deepEqual(older.applied, [])
  const readyz = await createDiagnostics({ key: 'x', schema, migrations, baseMigrations: BASE_MIGRATIONS, databaseUrl: () => runtimeUrl }).readyz.GET(new Request('http://m/readyz'), {})
  assert.equal(readyz.status, 200)
  // Las tablas de la base que crea una migración nueva también quedan de solo lectura para el rol de ejecución.
  await assert.rejects(sql(runtimeUrl, `INSERT INTO ${schema}.base_future VALUES (1)`), (e: unknown) => (e as { code?: string }).code === '42501')
  // Y la del módulo siguen numerándose desde 0001, en su propio historial.
  assert.deepEqual((await sql(ownerUrl, `SELECT version, name FROM ${schema}.migrations`)).rows, [{ version: 1, name: 'domain' }])
})

test('un módulo sin entrada de clientes migra como antes: ni historial ni tablas de la base', async () => {
  const result = await migrate({ ownerUrl, runtimeRole, schema: 'door_none', migrations })
  assert.deepEqual(Object.keys(result).sort(), ['alreadyApplied', 'applied'])
  assert.deepEqual((await sql(ownerUrl, "SELECT tablename FROM pg_tables WHERE schemaname = 'door_none' ORDER BY 1")).rows.map(row => row.tablename), ['customers', 'migrations', 'orders', 'products', 'requests'])
})
