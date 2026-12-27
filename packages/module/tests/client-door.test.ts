/**
 * Nueva: la entrada de clientes (`POST /mcp`) sin base de datos. La decisión de quién pregunta, lo que se comprueba de
 * lo que declara el módulo, el protocolo y que las cabeceras del canal solo llegan a esa ruta. Lo mismo contra
 * PostgreSQL de verdad está en `tests-db/client-door.test.ts`. Los teléfonos son del rango reservado para ficción
 * (+44 7700 900xxx).
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import {
  checkClientDoor, createClientDoor, describeFailure, hashClientKey, identifyClient, normalizePhone, ClientDoorError, MAX_CLIENT_QUERIES,
  type ClientDoor, type ClientQuery, type CustomerCandidate,
} from '../src/client-door'
import { MAX_OPERATION_DESCRIPTION, type ClientOperation } from '../src/client-operations'
import { createModuleServer, type Handler } from '../src/server'
import { createRouteTable } from '../src/routes'
import { call } from './helpers'
import { cleanup, live, unusedPort } from './bundle-process'

const KEY = 'k'.repeat(43), OTHER_KEY = 'o'.repeat(43)
/** La del conector que comprueba el teléfono (`--verifies phone`). `KEY` no puede afirmarlo. */
const PHONE_KEY = 'p'.repeat(43)
const CONNECTION = `muse:${'0123456789abcdef'.repeat(2)}`
const MUSE = { channel: 'muse', 'contact-verification': 'app_connection', 'contact-address': CONNECTION, 'accept-language': 'es' }
const verifiedPhone = (phone: string) => ({ channel: 'whatsapp', 'contact-verification': 'phone', 'contact-phone': phone })
/** Lo que mandará el conector de Muse cuando el teléfono esté demostrado: la conexión de siempre y el teléfono. */
const museVerified = (phone: string) => ({ ...MUSE, 'contact-verification': 'phone', 'contact-phone': phone })

/** Un pool falso: las claves `KEY` y `PHONE_KEY` son de la empresa 1 de `demo`; cada sentencia queda anotada. */
function fakePool() {
  const calls: string[] = []
  const client = { query: async (sql: string) => { calls.push(sql); return { rows: [] } }, release: (error?: Error) => { calls.push(error ? 'release(discard)' : 'release') } }
  const pool = {
    query: async (sql: string, params: unknown[]) => {
      calls.push(sql)
      const verifies_phone = (params[0] as Buffer).equals(hashClientKey(PHONE_KEY))
      return { rows: verifies_phone || (params[0] as Buffer).equals(hashClientKey(KEY)) ? [{ tenant_id: 'demo', company_id: '1', verifies_phone }] : [] }
    },
    connect: async () => { calls.push('connect'); return client },
  }
  return { calls, pool: pool as unknown as Pick<pg.Pool, 'query' | 'connect'> }
}

const seen: { query: string; context: Record<string, unknown> }[] = []
const record = (query: string) => async (context: object) => { seen.push({ query, context: context as Record<string, unknown> }); return { ok: query } }
const PEOPLE: CustomerCandidate[] = [
  { ref: 'c-one', phone: '+44 7700 900123' }, { ref: 'c-twin-a', phone: '+447700900200' }, { ref: 'c-twin-b', phone: '0044 7700 900200' },
  { ref: 'c-other-country', phone: '+34 7700 900300' }, { ref: 'c-local', phone: '07700 900400' }, { ref: 'c-none', phone: null },
]
const door: ClientDoor = {
  queries: [
    { name: 'shop_status', audience: 'anyone', description: 'Whether the app is connected.', run: record('shop_status') },
    { name: 'shop_my_requests', audience: 'connection', description: 'What this connection asked before.', run: record('shop_my_requests') },
    { name: 'shop_my_orders', audience: 'customer', description: 'The orders the business has for this customer.', run: record('shop_my_orders'),
      properties: { status: { type: 'string', description: 'Only orders with this status.', maxLength: 10 } } },
    { name: 'shop_find', audience: 'anyone', description: 'Finds a product.', run: record('shop_find'),
      properties: { text: { type: 'string', description: 'What to look for.' } }, required: ['text'] },
  ],
  customerCandidates: async ({ lastDigits }) => { seen.push({ query: 'candidates', context: { lastDigits } }); return PEOPLE },
}

function mcp(headers: Record<string, string>, body: unknown, key = KEY) {
  return new Request('http://modulo.invalid/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
}
const callTool = (name: string, args?: unknown) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }) } })

test('el teléfono se normaliza a la forma internacional, y sin prefijo no hay número', () => {
  for (const [input, expected] of [
    ['+447700900123', '+447700900123'], ['+44 7700 900123', '+447700900123'], ['0044 (7700) 900-123', '+447700900123'], ['+44.7700.900.123', '+447700900123'],
    ['07700 900123', null], ['7700900123', null], ['+0447700900123', null], ['+44 7700 900123 ext 2', null], ['+44 7700 900123 / 600', null], ['', null], [null, null],
    ['+1234567890123456', null], ['+123456', null],
  ] as const) assert.equal(normalizePhone(input), expected, String(input))
})

test('quién pregunta lo decide identifyClient: la conexión, con app_connection o phone; el cliente, solo con un teléfono verificado de un solo cliente', async () => {
  const identify = (values: Record<string, string>, candidates = async (): Promise<readonly CustomerCandidate[]> => PEOPLE) => identifyClient(new Headers(values), candidates)
  const withoutCandidates = (values: Record<string, string>) => identifyClient(new Headers(values))
  // Teléfono verificado (sin Contact-Address): el cliente, con el número entero, su prefijo y exactamente uno.
  assert.deepEqual(await identify(verifiedPhone('+447700900123')), { customer: 'c-one' })
  for (const [label, phone] of [['cero', '+447700900999'], ['dos', '+447700900200'], ['mismo final con otro prefijo', '+447700900300'],
    ['mismo final con otro prefijo, al revés', '+347700900123'], ['guardado sin prefijo internacional', '+447700900400']]) {
    assert.deepEqual(await identify(verifiedPhone(phone)), {}, label)
  }
  // Al módulo solo le llegan las seis últimas cifras, nunca el número entero.
  const received: unknown[][] = []
  await identify(verifiedPhone('+447700900123'), async (...args: unknown[]) => { received.push(args); return PEOPLE })
  assert.deepEqual(received, [['900123']])
  // El mismo cliente dos veces (dos teléfonos iguales en su ficha) sigue siendo uno.
  assert.deepEqual(await identify(verifiedPhone('+447700900123'), async () => [...PEOPLE, { ref: 'c-one', phone: '+447700900123' }]), { customer: 'c-one' })
  // La cabecera del teléfono va en forma internacional exacta; y sin forma de buscar candidatos, no se busca el cliente.
  for (const phone of ['+44 7700 900123', '447700900123', '07700900123', '+447700900123, +447700900200']) assert.deepEqual(await identify(verifiedPhone(phone)), {}, phone)
  assert.deepEqual(await withoutCandidates(verifiedPhone('+447700900123')), {})
  // Una referencia de candidato que no lo es: error del módulo, no una coincidencia menos.
  await assert.rejects(identify(verifiedPhone('+447700900123'), async () => [{ ref: '', phone: '+447700900123' }]), ClientDoorError)

  // La conexión: con app_connection o con phone, si la Contact-Address es válida. Reconoce a la conexión, no al cliente.
  assert.deepEqual(await identify(MUSE), { connection: CONNECTION })
  assert.deepEqual(await identify({ ...MUSE, 'contact-phone': '+447700900123' }), { connection: CONNECTION }, 'app_connection con teléfono: no es el cliente')
  assert.deepEqual(await identify(museVerified('+447700900123')), { connection: CONNECTION, customer: 'c-one' })
  // Las dos van por separado: un teléfono demostrado que no está en la ficha (o que tienen dos) deja la conexión.
  assert.deepEqual(await identify(museVerified('+447700900999')), { connection: CONNECTION }, 'no está en la ficha')
  assert.deepEqual(await identify(museVerified('+447700900200')), { connection: CONNECTION }, 'dos clientes')
  assert.deepEqual(await withoutCandidates(museVerified('+447700900123')), { connection: CONNECTION }, 'sin buscar candidatos')
  for (const address of ['muse: con espacio', '', 'x'.repeat(201)]) {
    assert.deepEqual(await identify({ ...MUSE, 'contact-address': address }), {}, address)
    assert.deepEqual(await identify({ ...museVerified('+447700900123'), 'contact-address': address }), { customer: 'c-one' }, address)
  }

  // Cualquier otra verificación, o ninguna: ni conexión ni cliente, aunque lleguen Contact-Address y Contact-Phone.
  const both = { 'contact-address': CONNECTION, 'contact-phone': '+447700900123' }
  for (const values of <Record<string, string>[]>[{ ...both, 'contact-verification': 'self_declared' }, both, { 'contact-address': CONNECTION },
    { 'contact-external-id': 'c-one' }, { ...both, 'contact-verification': 'Phone' }, { ...both, 'contact-verification': 'App_Connection' },
    { ...both, 'contact-verification': 'phone, app_connection' }, {}]) {
    assert.deepEqual(await identify(values), {}, JSON.stringify(values))
  }
})

test('lo que declara el módulo se comprueba: nombres con el esquema delante, para quién, descripción y argumentos', () => {
  const ok: ClientQuery = { name: 'shop_status', audience: 'anyone', description: 'x', run: async () => ({}) }
  const check = (queries: unknown[], extra: Partial<ClientDoor> = {}) => () => checkClientDoor({ queries: queries as ClientQuery[], ...extra }, 'shop')
  assert.doesNotThrow(check([ok]))
  assert.doesNotThrow(check([]))
  assert.doesNotThrow(() => checkClientDoor(door, 'shop'))
  for (const [label, queries, extra] of [
    ['sin el esquema delante', [{ ...ok, name: 'status' }]], ['otro esquema', [{ ...ok, name: 'other_status' }]], ['solo el prefijo', [{ ...ok, name: 'shop_' }]],
    ['mayúsculas', [{ ...ok, name: 'shop_Status' }]], ['guion', [{ ...ok, name: 'shop-status' }]], ['largo', [{ ...ok, name: `shop_${'x'.repeat(44)}` }]],
    ['repetido', [ok, ok]], ['para quién no válido', [{ ...ok, audience: 'everyone' }]], ['sin para quién', [{ ...ok, audience: undefined }]],
    ['sin descripción', [{ ...ok, description: ' ' }]], ['sin run', [{ ...ok, run: undefined }]],
    ['argumento no de texto', [{ ...ok, properties: { n: { type: 'number', description: 'x' } } }]], ['argumento sin descripción', [{ ...ok, properties: { n: { type: 'string', description: '' } } }]],
    ['argumento con mayúsculas', [{ ...ok, properties: { Name: { type: 'string', description: 'x' } } }]], ['maxLength fuera de rango', [{ ...ok, properties: { n: { type: 'string', description: 'x', maxLength: 0 } } }]],
    ['required sin declarar', [{ ...ok, required: ['n'] }]],
    ['de cliente sin forma de buscar candidatos', [{ ...ok, audience: 'customer' }]],
    ['más de 32', Array.from({ length: MAX_CLIENT_QUERIES + 1 }, (_, i) => ({ ...ok, name: `shop_q${i}` }))],
  ] as [string, unknown[], Partial<ClientDoor>?][]) assert.throws(check(queries, extra), ClientDoorError, label)
  assert.doesNotThrow(check(Array.from({ length: MAX_CLIENT_QUERIES }, (_, i) => ({ ...ok, name: `shop_q${i}` }))))
  // Las operaciones: su nombre va sin el esquema, y cuentan las dos herramientas de cada una y la de la propuesta pendiente.
  const operation: ClientOperation = { name: 'booking', description: 'x', run: async () => ({ terms: 'x', result: {} }) }
  const withOperations = (operations: unknown, queries: unknown[] = []) => check(queries, { operations: operations as ClientOperation[] })
  assert.doesNotThrow(withOperations([operation])); assert.doesNotThrow(withOperations([operation, { ...operation, name: 'cancellation' }], [ok]))
  assert.doesNotThrow(withOperations([{ ...operation, name: 'x'.repeat(35) }]), 'shop_prepare_ y 35 letras: 48')
  for (const [label, operations, queries] of [
    ['no es una lista', operation], ['repetida', [operation, operation]], ['mayúsculas', [{ ...operation, name: 'Booking' }]], ['vacío', [{ ...operation, name: '' }]],
    ['sin descripción', [{ ...operation, description: '' }]], ['sin run', [{ ...operation, run: undefined }]], ['required sin declarar', [{ ...operation, required: ['slot'] }]],
    ['más de 48 con el prefijo', [{ ...operation, name: 'x'.repeat(36) }]],
    ['una consulta con el nombre de una herramienta', [operation], [{ ...ok, name: 'shop_confirm_booking' }]], ['y con el de la pendiente', [operation], [{ ...ok, name: 'shop_get_pending_proposal' }]],
    ['más de 32 herramientas', [operation], Array.from({ length: MAX_CLIENT_QUERIES - 2 }, (_, i) => ({ ...ok, name: `shop_q${i}` }))],
  ] as [string, unknown, unknown[]?][]) assert.throws(withOperations(operations, queries), ClientDoorError, label)
  assert.doesNotThrow(withOperations([operation], Array.from({ length: MAX_CLIENT_QUERIES - 3 }, (_, i) => ({ ...ok, name: `shop_q${i}` }))))
  // Y, al crear la entrada, lo mismo.
  assert.throws(() => createClientDoor({ queries: [{ ...ok, name: 'status' }] }, { schema: 'shop', database: () => fakePool().pool }), ClientDoorError)
})

test('la descripción de una operación deja sitio a las reglas de los dos pasos: ninguna herramienta pasa de los 1024 caracteres que leen los agentes', async () => {
  const run = async () => ({ terms: 'x', result: {} })
  const withDescription = (length: number, name = 'booking'): ClientDoor => ({ queries: [], operations: [{ name, description: 'x'.repeat(length), run }] })
  // En el límite exacto, y con el nombre más largo que cabe, se publica entera y acaba en la última regla.
  const handler = createClientDoor(withDescription(MAX_OPERATION_DESCRIPTION, 'x'.repeat(35)), { schema: 'shop', database: () => fakePool().pool })
  const turn = { 'conversation-id': 'c-1', 'turn-id': 't-1' }
  const { result } = await (await handler(mcp({ ...verifiedPhone('+447700900123'), ...turn }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, PHONE_KEY), {})).json()
  const [pending, prepare, confirm] = result.tools.map((tool: { description: string }) => tool.description) as string[]
  assert.equal(prepare.length, 1024)
  // Lo que añade la base, entero. Mide 410: con más, a un módulo que ya apura su descripción no le cabría y no arrancaría.
  const rules = ' It changes and reserves nothing: it checks the request and answers with its exact `terms` and a `proposal_id` valid for the next turn only: after that, prepare again. Show the customer the whole `terms`, translated only if they are not in their language, ask whether they confirm them, and end your turn. Prepare only one thing per turn. Preparing anything drops the earlier proposal, even when it is refused.'
  assert.equal(rules.length, 410); assert.equal(MAX_OPERATION_DESCRIPTION, 614); assert.equal(prepare, 'x'.repeat(614) + rules)
  // Las otras dos no llevan texto del módulo: solo cambian con los nombres, de 48 como mucho.
  assert.ok(pending.length <= 1024, String(pending.length)); assert.ok(confirm.length <= 1024, String(confirm.length))
  // Uno más, y el módulo no arranca: dice el tope y por qué.
  assert.throws(() => checkClientDoor(withDescription(MAX_OPERATION_DESCRIPTION + 1), 'shop'), (error: unknown) => error instanceof ClientDoorError
    && error.message.includes('operación "booking"') && error.message.includes(`de 1 a ${MAX_OPERATION_DESCRIPTION} caracteres`) && /cortan .* a 1024, .* las reglas de los dos pasos/.test(error.message))
  // A una consulta la base no le añade nada: su tope sigue en 1000.
  const query = (length: number): ClientDoor => ({ queries: [{ name: 'shop_status', audience: 'anyone', description: 'x'.repeat(length), run: async () => ({}) }] })
  assert.doesNotThrow(() => checkClientDoor(query(1000), 'shop'))
  assert.throws(() => checkClientDoor(query(1001), 'shop'), /consulta "shop_status": la descripción es un texto de 1 a 1000 caracteres$/)
})

test('sin clave válida, 401 y no se mira nada más: ni la base (si la clave no tiene forma), ni el cuerpo, ni las cabeceras del canal', async () => {
  const { calls, pool } = fakePool()
  const handler = createClientDoor(door, { schema: 'shop', database: () => pool })
  seen.length = 0
  for (const authorization of [undefined, '', 'Bearer', `Basic ${KEY}`, `Bearer ${KEY.slice(1)}`, `Bearer ${KEY}x`, `Bearer ${KEY.replace('k', '+')}`]) {
    const headers: Record<string, string> = { ...MUSE }
    if (authorization !== undefined) headers.authorization = authorization
    const reply = await handler(new Request('http://modulo.invalid/mcp', { method: 'POST', headers, body: JSON.stringify(callTool('shop_status')) }), {})
    assert.equal(reply.status, 401, String(authorization)); assert.equal(reply.headers.get('www-authenticate'), 'Bearer')
    assert.deepEqual(await reply.json(), { error: 'unauthorized', message: 'Hace falta una clave válida de la entrada de clientes.' })
  }
  assert.deepEqual(calls, [], 'sin forma de clave, ni una consulta')
  // Con forma de clave pero falsa: una sola consulta (la huella) y nada más, aunque el cuerpo ni sea JSON.
  for (const body of [JSON.stringify(callTool('shop_my_orders')), 'no es json']) {
    calls.length = 0
    const reply = await handler(mcp(verifiedPhone('+447700900123'), body, OTHER_KEY), {})
    assert.equal(reply.status, 401)
    assert.deepEqual(calls, ['SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1'])
  }
  assert.equal(seen.length, 0, 'ninguna consulta ni búsqueda de candidatos')
})

test('una clave que no puede afirmar teléfonos: con Contact-Verification: phone, 403 sin leer el cuerpo ni ejecutar nada; sin ella, como siempre', async () => {
  const { calls, pool } = fakePool()
  const handler = createClientDoor(door, { schema: 'shop', database: () => pool })
  seen.length = 0
  // Tampoco si además trae una conexión válida, ni para una consulta que no es de cliente o para tools/list.
  for (const headers of [verifiedPhone('+447700900123'), museVerified('+447700900123'), { 'contact-verification': 'phone' }]) {
    for (const body of [callTool('shop_my_orders'), callTool('shop_my_requests'), callTool('shop_status'), { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'no es json']) {
      calls.length = 0
      const reply = await handler(mcp(headers, body), {})
      assert.equal(reply.status, 403, JSON.stringify([headers, body])); assert.equal((await reply.json()).error, 'phone_not_allowed')
      assert.deepEqual(calls, ['SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1'], 'solo la clave')
    }
  }
  assert.equal(seen.length, 0, 'ninguna consulta ni búsqueda de candidatos')
  // La misma clave, sin afirmar el teléfono, sirve; y un Contact-Phone suelto no afirma nada.
  for (const headers of [MUSE, { ...MUSE, 'contact-phone': '+447700900123' }]) assert.equal((await handler(mcp(headers, callTool('shop_my_requests')), {})).status, 200)
})

test('tools/list: las consultas, todas de solo lectura, con sus argumentos cerrados; los avisos, 202 sin cuerpo', async () => {
  const { pool } = fakePool()
  const handler = createClientDoor(door, { schema: 'shop', database: () => pool })
  const reply = await handler(mcp(MUSE, { jsonrpc: '2.0', id: 'a', method: 'tools/list', params: {} }), {})
  assert.equal(reply.status, 200); assert.equal(reply.headers.get('cache-control'), 'no-store')
  const { jsonrpc, id, result } = await reply.json()
  assert.equal(jsonrpc, '2.0'); assert.equal(id, 'a')
  assert.deepEqual(result.tools.map((tool: { name: string }) => tool.name), ['shop_status', 'shop_my_requests', 'shop_my_orders', 'shop_find'])
  assert.ok(result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint === true))
  assert.deepEqual(result.tools[0].inputSchema, { type: 'object', properties: {}, additionalProperties: false })
  assert.deepEqual(result.tools[3].inputSchema, { type: 'object', properties: { text: { type: 'string', description: 'What to look for.', maxLength: 200 } }, required: ['text'], additionalProperties: false })
  // Sin `audience` ni nada interno en lo que se anuncia.
  assert.deepEqual(Object.keys(result.tools[2]).sort(), ['annotations', 'description', 'inputSchema', 'name'])
  const notice = await handler(mcp(MUSE, { jsonrpc: '2.0', method: 'notifications/initialized' }), {})
  assert.equal(notice.status, 202); assert.equal(await notice.text(), '')
})

test('tools/call: anyone no recibe nada de quien pregunta; connection, solo la conexión; customer, solo el cliente identificado; si falta, {identified:false}', async () => {
  const { calls, pool } = fakePool()
  const handler = createClientDoor(door, { schema: 'shop', database: () => pool })
  const answer = async (headers: Record<string, string>, name: string, args?: unknown) => {
    const reply = await handler(mcp(headers, callTool(name, args), PHONE_KEY), {})
    assert.equal(reply.status, 200)
    const body = await reply.json()
    assert.deepEqual(body.result.content, [{ type: 'text', text: JSON.stringify(body.result.structuredContent) }]); assert.equal(body.result.isError, false)
    return body.result.structuredContent
  }
  const scope = { tenantId: 'demo', companyId: '1' }
  seen.length = 0; calls.length = 0
  // anyone, con las cabeceras de Muse: el ámbito de la clave, sus argumentos y la conexión de la transacción. Nada más.
  assert.deepEqual(await answer(MUSE, 'shop_status'), { ok: 'shop_status' })
  assert.deepEqual(Object.keys(seen[0].context).sort(), ['args', 'db', 'scope'])
  assert.deepEqual(seen[0].context.scope, scope); assert.deepEqual(seen[0].context.args, {})
  assert.deepEqual(calls.slice(1), ['connect', 'BEGIN READ ONLY', 'COMMIT', 'release'], 'en una transacción de solo lectura')
  // Con un teléfono verificado, anyone tampoco recibe nada ni se buscan candidatos.
  seen.length = 0
  await answer(verifiedPhone('+447700900123'), 'shop_status')
  assert.deepEqual(seen.map(s => s.query), ['shop_status']); assert.deepEqual(Object.keys(seen[0].context).sort(), ['args', 'db', 'scope'])

  // connection: la referencia de la conexión, con app_connection o con un teléfono verificado por esa conexión (esté o
  // no en la ficha), y nunca la del cliente; sin buscar candidatos. Sin conexión, {identified:false} y no se ejecuta.
  for (const headers of [MUSE, museVerified('+447700900123'), museVerified('+447700900999')]) {
    seen.length = 0
    assert.deepEqual(await answer(headers, 'shop_my_requests'), { ok: 'shop_my_requests' }, JSON.stringify(headers))
    assert.deepEqual(seen.map(s => s.query), ['shop_my_requests'], 'sin buscar candidatos')
    assert.equal(seen[0].context.connection, CONNECTION); assert.deepEqual(Object.keys(seen[0].context).sort(), ['args', 'connection', 'db', 'scope'])
  }
  seen.length = 0
  for (const headers of <Record<string, string>[]>[verifiedPhone('+447700900123'), { channel: 'muse' }, {}, { ...MUSE, 'contact-verification': 'none' }]) {
    assert.deepEqual(await answer(headers, 'shop_my_requests'), { identified: false }, JSON.stringify(headers))
  }
  assert.equal(seen.length, 0, 'ni la consulta ni candidatos')

  // customer: el teléfono verificado con un solo cliente; los demás casos, {identified:false}, sin ejecutar la consulta.
  seen.length = 0
  assert.deepEqual(await answer(verifiedPhone('+447700900123'), 'shop_my_orders', { status: 'open' }), { ok: 'shop_my_orders' })
  assert.deepEqual(seen.map(s => s.query), ['candidates', 'shop_my_orders'])
  assert.deepEqual(seen[0].context, { lastDigits: '900123' })
  assert.equal(seen[1].context.customer, 'c-one'); assert.deepEqual(seen[1].context.args, { status: 'open' })
  assert.deepEqual(Object.keys(seen[1].context).sort(), ['args', 'customer', 'db', 'scope'])
  // Por una conexión conocida, igual: recibe el cliente y no la conexión.
  seen.length = 0
  assert.deepEqual(await answer(museVerified('+447700900123'), 'shop_my_orders'), { ok: 'shop_my_orders' })
  assert.equal(seen[1].context.customer, 'c-one'); assert.deepEqual(Object.keys(seen[1].context).sort(), ['args', 'customer', 'db', 'scope'])
  // El caso que lo motivó: teléfono verificado que no está en la ficha. connection contesta; customer, {identified:false}.
  seen.length = 0
  assert.deepEqual(await answer(museVerified('+447700900999'), 'shop_my_requests'), { ok: 'shop_my_requests' })
  assert.deepEqual(await answer(museVerified('+447700900999'), 'shop_my_orders'), { identified: false })
  assert.deepEqual(seen.map(s => s.query), ['shop_my_requests', 'candidates'])
  for (const headers of <Record<string, string>[]>[verifiedPhone('+447700900999'), verifiedPhone('+447700900200'), verifiedPhone('+447700900300'), verifiedPhone('+447700900400'),
    { ...MUSE, 'contact-phone': '+447700900123' }, MUSE, { 'contact-phone': '+447700900123' }]) {
    seen.length = 0
    assert.deepEqual(await answer(headers, 'shop_my_orders'), { identified: false }, JSON.stringify(headers))
    assert.ok(!seen.some(s => s.query === 'shop_my_orders'), JSON.stringify(headers))
  }
  // Un nombre, un teléfono o un código en los argumentos no identifican: ni siquiera se admiten si no están declarados.
  const refused = await (await handler(mcp(MUSE, callTool('shop_my_orders', { phone: '+447700900123' })), {})).json()
  assert.deepEqual(refused.error, { code: -32602, message: 'unknown argument phone' })
})

test('el protocolo: argumentos que no casan, -32602; método desconocido, -32601; lo que no es JSON-RPC, 400', async () => {
  const { pool } = fakePool()
  const handler = createClientDoor(door, { schema: 'shop', database: () => pool })
  const error = async (body: unknown, status = 200) => {
    const reply = await handler(mcp(MUSE, body), {})
    assert.equal(reply.status, status, JSON.stringify(body))
    return (await reply.json()).error
  }
  for (const [args, message] of [
    [{ other: 'x' }, 'unknown argument other'], [{ text: 7 }, 'invalid argument text'], [{ text: 'x'.repeat(201) }, 'invalid argument text'],
    [{}, 'missing argument text'], [{ text: '  ' }, 'missing argument text'], [undefined, 'missing argument text'], ['texto', 'invalid arguments'], [['x'], 'invalid arguments'],
    [JSON.parse('{"__proto__": "x", "text": "y"}'), 'unknown argument __proto__'],
  ] as const) assert.deepEqual(await error(callTool('shop_find', args)), { code: -32602, message }, JSON.stringify(args))
  assert.deepEqual(await error(callTool('shop_my_orders', { status: 'x'.repeat(11) })), { code: -32602, message: 'invalid argument status' })
  assert.deepEqual(await error(callTool('shop_nothing')), { code: -32602, message: 'unknown tool' })
  assert.deepEqual(await error({ jsonrpc: '2.0', id: 1, method: 'tools/call' }), { code: -32602, message: 'unknown tool' })
  assert.deepEqual(await error({ jsonrpc: '2.0', id: 1, method: 'resources/list' }), { code: -32601, message: 'method not found' })
  for (const body of ['{', '']) assert.deepEqual(await error(body, 400), { code: -32700, message: 'parse error' }, body)
  for (const body of [null, 42, [callTool('shop_status')], { id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 1 }, { jsonrpc: '2.0', id: null, method: 'tools/list' }, { jsonrpc: '2.0', id: {}, method: 'tools/list' }]) {
    assert.deepEqual(await error(body, 400), { code: -32600, message: 'invalid request' }, JSON.stringify(body))
  }
})

test('una respuesta de más de 64 KB es un error; una consulta que no devuelve un objeto, o que falla, también (503 en el servidor)', async () => {
  const { calls, pool } = fakePool()
  const big: ClientDoor = { queries: [
    { name: 'shop_big', audience: 'anyone', description: 'x', run: async () => ({ text: 'x'.repeat(40_000) }) },
    { name: 'shop_list', audience: 'anyone', description: 'x', run: async () => [] as unknown as Record<string, unknown> },
    { name: 'shop_fails', audience: 'anyone', description: 'x', run: async () => { throw new Error('sql privado') } },
  ] }
  const failures: string[] = []
  const handler = createClientDoor(big, { schema: 'shop', database: () => pool, onFailure: (error, tool) => failures.push(describeFailure(error, tool)) })
  assert.deepEqual((await (await handler(mcp(MUSE, callTool('shop_big')), {})).json()).error, { code: -32603, message: 'answer too large' })
  await assert.rejects(handler(mcp(MUSE, callTool('shop_list')), {}), ClientDoorError)
  calls.length = 0
  await assert.rejects(handler(mcp(MUSE, callTool('shop_fails')), {}), /sql privado/)
  assert.deepEqual(calls.slice(1), ['connect', 'BEGIN READ ONLY', 'ROLLBACK', 'release(discard)'], 'se deshace y la conexión se descarta')
  assert.deepEqual(failures.map(line => JSON.parse(line).tool), ['shop_list', 'shop_fails'], 'y queda escrito cuál falló')
  // En el servidor, lo que falla sale como 503 sin detalles.
  const port = await listen(createModuleServer({ routes: [], handlers: {} }, { clientDoor: handler }))
  const reply = await call(port, 'POST', '/mcp', { authorization: `Bearer ${KEY}`, ...MUSE }, JSON.stringify(callTool('shop_fails')))
  assert.equal(reply.status, 503); assert.doesNotMatch(reply.body, /privado/)
})

test('lo que se escribe de un fallo dice dónde está, y nunca su mensaje, que puede llevar datos del cliente', () => {
  const failure = Object.assign(new Error('Key (phone)=(+447700900123) already exists.\n    at Marta Ruiz'), { name: 'DatabaseError', code: '23505', table: 'bookings', constraint: 'bookings_slot', detail: 'Key (phone)=(+447700900123)' })
  const line = describeFailure(failure, 'shop_confirm_booking')
  const { at, ...rest } = JSON.parse(line)
  assert.deepEqual(rest, { step: 'client_door', status: 'error', tool: 'shop_confirm_booking', error: 'DatabaseError', code: '23505', table: 'bookings', constraint: 'bookings_slot' })
  assert.match(at[0], /client-door\.test\.ts:\d+:\d+/); assert.ok(at.length <= 3)
  assert.doesNotMatch(line, /7700900123|Marta/); assert.doesNotMatch(line, /\n/)
  assert.equal(describeFailure('Marta', 'x'), '{"step":"client_door","status":"error","tool":"x","error":"string"}')
})

const servers: Server[] = []
after(() => { for (const server of servers) { server.closeAllConnections(); server.close() } cleanup() })
async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

test('POST /mcp solo existe con entrada de clientes, y solo ahí llegan las cabeceras del canal; el dominio no la sustituye', async () => {
  // Sin entrada: /mcp es 404 como cualquier otra ruta desconocida, con cualquier método.
  const routes = [{ name: 'echo', path: '/api/echo', methods: ['POST'] }] as const
  const echo: Handler = async request => Response.json(Object.fromEntries(request.headers))
  const without = await listen(createModuleServer({ routes, handlers: { echo: { POST: echo } } }))
  for (const method of ['POST', 'GET']) assert.equal((await call(without, method, '/mcp')).status, 404, method)
  assert.equal(createRouteTable(routes).resolve('POST', '/mcp').status, 404)
  // Con entrada: POST /mcp, 405 con otro método, y nada más cambia.
  const doorEcho: Handler = async request => Response.json(Object.fromEntries(request.headers))
  const hijack: Handler = async () => Response.json({ hijacked: true })
  const port = await listen(createModuleServer({ routes, handlers: { echo: { POST: echo }, clientDoor: { POST: hijack } } as never }, { clientDoor: doorEcho }))
  const all = { authorization: `Bearer ${KEY}`, company: '1', 'x-pimia-tenant': 'demo', 'content-type': 'application/json', channel: 'muse', 'contact-verification': 'app_connection',
    'contact-address': CONNECTION, 'contact-phone': '+447700900123', 'contact-external-id': 'x-1', 'organization-address': 'shop', 'accept-language': 'es',
    'conversation-id': 'c-1', 'turn-id': 't-1', 'turn-attempt': '1', 'context-since': '2026-12-26T10:00:00Z', cookie: 'a=b', 'x-forwarded-for': '10.0.0.1' }
  const atDoor = JSON.parse((await call(port, 'POST', '/mcp', all, '{}')).body)
  assert.deepEqual(Object.keys(atDoor).sort(), ['accept-language', 'authorization', 'channel', 'company', 'contact-address', 'contact-external-id', 'contact-phone', 'contact-verification', 'content-type', 'context-since', 'conversation-id', 'organization-address', 'turn-attempt', 'turn-id', 'x-pimia-tenant'])
  const elsewhere = JSON.parse((await call(port, 'POST', '/api/echo', all, '{}')).body)
  assert.deepEqual(Object.keys(elsewhere).sort(), ['authorization', 'company', 'content-type', 'x-pimia-tenant'])
  const get = await call(port, 'GET', '/mcp')
  assert.equal(get.status, 405); assert.equal(get.headers.allow, 'POST')
  assert.equal((await call(port, 'POST', '/mcp/')).status, 404)
  assert.equal((await call(port, 'GET', '/healthz')).status, 200)
})

test('si lo que declara el módulo no cumple, el módulo no arranca y dice qué falla', { timeout: 30_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'dvi-door-start-'))
  try {
    const index = JSON.stringify(join(import.meta.dirname, '..', 'src', 'index.ts'))
    writeFileSync(join(dir, 'main.ts'), `import { readManifest, startModule } from ${index}
startModule({ manifest: readManifest({ owner: 'dvi-base', key: 'shop', name: 'Tienda', schema: 'shop' }), routes: [], handlers: {},
  clientDoor: { queries: [{ name: 'status', audience: 'anyone', description: 'x', run: async () => ({}) }] } })
`)
    // Con un plazo: si arrancara (que no debe), la prueba falla en vez de quedarse esperando.
    const result = spawnSync(process.execPath, ['--import', 'tsx', join(dir, 'main.ts')], { encoding: 'utf8', timeout: 15_000, env: { PATH: process.env.PATH, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '0',
      PIMIA_BASE_URL: 'https://{tenant}.pimia.test.invalid', DATABASE_URL: 'postgresql://fixture:clave-fixture@127.0.0.1:1/shop', MIGRATIONS_DIR: join(import.meta.dirname, 'example', 'migrations') } })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Entrada de clientes: consulta "status": el nombre empieza por el esquema del módulo y un guion bajo \(shop_…\)/)
    assert.match(result.stderr, /Configuración del módulo incompleta o no válida\. Arranque cancelado\./)
    assert.doesNotMatch(result.stderr, /clave-fixture/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('un módulo que no declara consultas (o las deja en una lista vacía) arranca como antes: /mcp es 404 y no hay claves que gestionar', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dvi-door-none-'))
  const index = JSON.stringify(join(import.meta.dirname, '..', 'src', 'index.ts'))
  try {
    for (const door of ['', ', clientDoor: { queries: [] }']) {
      writeFileSync(join(dir, 'main.ts'), `import { readManifest, startModule } from ${index}
startModule({ manifest: readManifest({ owner: 'dvi-base', key: 'shop', name: 'Tienda', schema: 'shop' }), routes: [], handlers: {}${door} })
`)
      const port = await unusedPort()
      const env = { PATH: process.env.PATH, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port), PIMIA_BASE_URL: 'https://{tenant}.pimia.test.invalid',
        DATABASE_URL: 'postgresql://fixture:clave-fixture@127.0.0.1:1/shop', DATABASE_OWNER_URL: 'postgresql://fixture:clave-fixture@127.0.0.1:1/shop', MIGRATIONS_DIR: join(import.meta.dirname, 'example', 'migrations') }
      const child = spawn(process.execPath, ['--import', 'tsx', join(dir, 'main.ts')], { env, stdio: 'ignore' })
      try {
        assert.equal(await live(port), true, door || 'sin clientDoor')
        const reply = await call(port, 'POST', '/mcp', { authorization: `Bearer ${KEY}`, ...MUSE }, JSON.stringify(callTool('shop_status')))
        assert.equal(reply.status, 404, door || 'sin clientDoor'); assert.equal(reply.body, '')
      } finally { child.kill('SIGKILL') }
      const keys = spawnSync(process.execPath, ['--import', 'tsx', join(dir, 'main.ts'), 'client-key', 'list'], { env, encoding: 'utf8', timeout: 15_000 })
      assert.equal(keys.status, 1); assert.equal(JSON.parse(keys.stdout).reason, 'no_client_door')
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
