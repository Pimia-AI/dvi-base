/**
 * Nueva: un módulo recién creado con `new-module` trae la entrada de clientes puesta y contesta por HTTP, con
 * PostgreSQL real, a `tools/list` y a su consulta de ejemplo con las cabeceras exactas que manda el conector de Muse.
 * El módulo se crea en una carpeta temporal y corre como
 * en su imagen: su bundle de producción con `node`, `node server.cjs migrate` y `node server.cjs client-key …`.
 */
import { test, before, after } from 'node:test'
import { spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildBundle } from '../src/build'
import { server, unusedPort, live, assert, type Instance } from '../tests/bundle-process'

const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
assert.ok(ownerUrl && runtimeUrl, 'Ejecuta con `npm run test:db`')
const REPO = resolve(import.meta.dirname, '..', '..', '..')
const COMMIT = 'e'.repeat(40)
const root = mkdtempSync(join(tmpdir(), 'dvi-door-module-'))
const moduleDir = join(root, 'examples', 'door-probe'), bundle = join(root, 'out', 'server.cjs'), uiDir = join(root, 'ui')
let env: Record<string, string | undefined> = {}, baseUrl = '', instance: Instance | undefined, created: { code: number | null; lines: Record<string, unknown>[] }

const run = (args: string[], extra: Record<string, string> = {}) => {
  const result = spawnSync(process.execPath, [bundle, ...args], { env: { ...env, DATABASE_OWNER_URL: ownerUrl, ...extra } as NodeJS.ProcessEnv, encoding: 'utf8' })
  return { code: result.status, lines: result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), output: result.stdout + result.stderr }
}

before(async () => {
  // Un repo mínimo con el workspace `examples/*`, que ve los paquetes de este (`node_modules` enlazado).
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'repo', private: true, workspaces: ['packages/*', 'examples/*'] }))
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'), 'dir')
  const result = spawnSync(process.execPath, [join(REPO, 'packages', 'module', 'bin', 'new-module.mjs'), 'door-probe', '--name', 'Prueba de entrada', '--owner', 'acme', '--root', root, '--no-install'], { encoding: 'utf8' })
  created = { code: result.status, lines: result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) }
  assert.equal(created.code, 0, result.stdout + result.stderr)
  await buildBundle(join(moduleDir, 'src', 'server', 'main.ts'), bundle, 'production')
  // Las pantallas no son lo que se prueba aquí: una interfaz construida mínima.
  mkdirSync(uiDir)
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><html><head><title>Prueba</title></head><body></body></html>')
  const port = await unusedPort()
  env = { PATH: process.env.PATH, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port), BUILD_REVISION: COMMIT,
    PIMIA_BASE_URL: 'https://{tenant}.pimia.test.invalid', PIMIA_HOST_ORIGINS: 'https://{tenant}.pimia.test.invalid',
    DATABASE_URL: runtimeUrl, MIGRATIONS_DIR: join(moduleDir, 'migrations'), UI_DIR: uiDir }
  baseUrl = `http://127.0.0.1:${port}`
})
after(async () => { await instance?.stop(); rmSync(root, { recursive: true, force: true }) })

/** Como el conector de Muse: la referencia de la conexión es un HMAC del negocio y la conexión, 16 bytes en hexadecimal. */
const contact = (connection: number) => `muse:${createHmac('sha256', 'connector-secret-for-tests').update(`door-probe:${connection}`).digest('hex').slice(0, 32)}`
/** La llamada tal cual la hace el conector de Muse: sus cabeceras y su cuerpo, con las claves en orden alfabético. */
async function asMuse(key: string, method: string, params: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST', redirect: 'manual',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json', 'Accept-Language': 'es',
      Channel: 'muse', 'Contact-Verification': 'app_connection', 'Contact-Address': contact(42) },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  })
  const text = await response.text()
  return { status: response.status, text, bytes: Buffer.byteLength(text), body: text ? JSON.parse(text) : null, headers: response.headers }
}
let key = ''

test('el módulo nuevo trae la entrada puesta: sus propias pruebas pasan y migrate aplica antes las migraciones de la base', { timeout: 60_000 }, () => {
  assert.equal(created.lines[0].step, 'template'); assert.equal(created.lines[0].schema, 'door_probe')
  // Sin NODE_TEST_CONTEXT: si no, el `node --test` de dentro informa al de fuera en vez de escribir su resultado.
  const { NODE_TEST_CONTEXT: _context, ...outer } = process.env
  const own = spawnSync(process.execPath, ['--import', 'tsx', '--test', join(moduleDir, 'tests', 'module.test.ts')], { cwd: REPO, env: outer, encoding: 'utf8' })
  assert.equal(own.status, 0, own.stdout + own.stderr)
  assert.match(own.stdout, /ℹ pass 3/); assert.match(own.stdout, /ℹ fail 0/)
  const first = run(['migrate'])
  assert.equal(first.code, 0, first.output)
  assert.deepEqual(first.lines, [
    { step: 'base_migrations', status: 'ok', schema: 'door_probe', applied: ['0001_client_keys', '0002_client_key_callers', '0003_client_proposals', '0004_client_proposal_answer_turn'], already_applied: 0 },
    { step: 'migrations', status: 'ok', schema: 'door_probe', applied: [], already_applied: 0 },
  ])
  const again = run(['migrate'])
  assert.deepEqual(again.lines, [
    { step: 'base_migrations', status: 'ok', schema: 'door_probe', applied: [], already_applied: 4 },
    { step: 'migrations', status: 'ok', schema: 'door_probe', applied: [], already_applied: 0 },
  ])
  assert.ok(!again.output.includes(new URL(ownerUrl).password), 'sin la contraseña')
})

test('la clave se crea en el servidor con el rol propietario y se enseña una vez; la orden dice cómo usarla si falta algo', () => {
  const made = run(['client-key', 'create', '--tenant', 'demo', '--company', '1', '--caller', 'muse'])
  assert.equal(made.code, 0, made.output); assert.equal(made.lines.length, 1)
  const line = made.lines[0]
  assert.deepEqual({ ...line, id: undefined, key: undefined }, { step: 'client_key', status: 'ok', action: 'create', tenant: 'demo', company: '1', caller: 'muse', verifies_phone: false, id: undefined, key: undefined,
    message: 'Guarda la clave ahora: no se vuelve a enseñar. En la base solo queda su huella.' })
  assert.match(line.key, /^[A-Za-z0-9_-]{43}$/); assert.match(line.id, /^[0-9a-f]{12}$/)
  key = line.key
  const listed = run(['client-key', 'list'])
  assert.equal(listed.code, 0); assert.deepEqual(listed.lines[0].keys.map((k: { id: string }) => k.id), [line.id])
  assert.ok(!listed.output.includes(key), 'list no enseña la clave')
  // La de un conector que comprueba el teléfono lo dice; `list` las distingue, y retirar una no toca la otra.
  const phone = run(['client-key', 'create', '--tenant', 'demo', '--company', '1', '--caller', 'whatsapp', '--verifies', 'phone']).lines[0]
  assert.equal(phone.caller, 'whatsapp'); assert.equal(phone.verifies_phone, true)
  assert.deepEqual(run(['client-key', 'list']).lines[0].keys.map((k: { caller: string; verifies_phone: boolean }) => [k.caller, k.verifies_phone]), [['muse', false], ['whatsapp', true]])
  assert.equal(run(['client-key', 'revoke', '--id', phone.id]).code, 0)
  const named = ['--tenant', 'demo', '--company', '1', '--caller', 'muse']
  for (const args of [['client-key'], ['client-key', 'create'], ['client-key', 'create', '--tenant', 'demo'], ['client-key', 'create', '--tenant', 'demo', '--company', '1'],
    ['client-key', 'create', '--tenant', 'Demo', '--company', '1', '--caller', 'muse'], ['client-key', 'create', ...named, '--verifies', 'email'], ['client-key', 'create', ...named, '--verifies'],
    ['client-key', 'revoke'], ['client-key', 'revoke', '--id', 'zz'], ['client-key', 'list', '--id', line.id], ['client-key', 'create', ...named, '--extra', 'x']]) {
    const reply = run(args)
    assert.equal(reply.code, 2, args.join(' ')); assert.equal(reply.lines[0].reason, 'usage', args.join(' '))
  }
  const noOwner = spawnSync(process.execPath, [bundle, 'client-key', 'list'], { env: env as NodeJS.ProcessEnv, encoding: 'utf8' })
  assert.equal(noOwner.status, 1); assert.equal(JSON.parse(noOwner.stdout).reason, 'configuration')
})

test('contesta por HTTP a tools/list y a su consulta de ejemplo con las cabeceras exactas de Muse, como las lee su conector', { timeout: 30_000 }, async t => {
  instance = server(env, bundle)
  assert.equal(await live(Number(env.PORT)), true, instance.output())
  const ready = await fetch(`${baseUrl}/readyz`)
  assert.equal(ready.status, 200); assert.deepEqual(await ready.json(), { status: 'ready' })
  // /api/version, lo que lee el DVI, dice lo mismo que antes: sin las migraciones de la base.
  assert.deepEqual(await (await fetch(`${baseUrl}/api/version`)).json(), { module: 'door-probe', commit: COMMIT, migrations: [] })

  const list = await asMuse(key, 'tools/list', {})
  t.diagnostic(`tools/list → ${list.status} ${list.text}`)
  // Lo que comprueba el conector: 200, 64 KB como mucho, `result` sin `error`, 32 consultas como mucho y de solo lectura.
  assert.equal(list.status, 200); assert.ok(list.bytes <= 64 * 1024); assert.equal(list.body.error, undefined)
  assert.equal(list.headers.get('content-type'), 'application/json'); assert.equal(list.headers.get('cache-control'), 'no-store')
  assert.deepEqual(list.body, { jsonrpc: '2.0', id: 1, result: { tools: [{
    name: 'door_probe_status',
    description: 'Whether this app of the business is connected. It is the example of the template and has no information about the business yet: do not use it for opening hours, prices or bookings.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  }] } })

  const call = await asMuse(key, 'tools/call', { name: 'door_probe_status', arguments: {} })
  t.diagnostic(`tools/call → ${call.status} ${call.text}`)
  assert.equal(call.status, 200); assert.ok(call.bytes <= 64 * 1024); assert.equal(call.body.error, undefined)
  // La respuesta útil, en structuredContent: inofensiva, sin horarios ni precios.
  assert.deepEqual(call.body.result.structuredContent, { app: 'Prueba de entrada', connected: true, business_information: false })
  assert.equal(call.body.result.isError, false)
  // Lo que Muse pasaría con otros detalles: el rechazo que su conector traduce (-32602).
  const refused = await asMuse(key, 'tools/call', { name: 'door_probe_status', arguments: { name: 'someone' } })
  assert.equal(refused.status, 200); assert.equal(refused.body.error.code, -32602)
  assert.ok(!instance.output().includes(key), 'el servidor no escribe la clave')
})

test('sin clave, con una falsa o con la retirada: 401; y GET /mcp, 405', async () => {
  for (const wrong of ['', 'x'.repeat(43), key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A')]) {
    const reply = await asMuse(wrong, 'tools/list', {})
    assert.equal(reply.status, 401, wrong); assert.equal(reply.headers.get('www-authenticate'), 'Bearer'); assert.equal(reply.body.error, 'unauthorized')
  }
  const id = run(['client-key', 'list']).lines[0].keys[0].id
  const revoked = run(['client-key', 'revoke', '--id', id])
  assert.equal(revoked.code, 0); assert.deepEqual(revoked.lines[0], { step: 'client_key', status: 'ok', action: 'revoke', id, tenant: 'demo', company: '1' })
  assert.equal((await asMuse(key, 'tools/list', {})).status, 401)
  assert.equal(run(['client-key', 'revoke', '--id', id]).lines[0].reason, 'not_found')
  // GET /mcp no existe como método.
  assert.equal((await fetch(`${baseUrl}/mcp`)).status, 405)
})
