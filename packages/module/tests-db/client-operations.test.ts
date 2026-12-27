/**
 * Nueva: preparar y confirmar (`client-operations.ts`) contra un PostgreSQL de verdad, por HTTP y con el rol de
 * ejecución. Un módulo de prueba (`desk_cases`) que reserva mesas con cupo y las cancela. Lo que se prueba es lo que la
 * base promete a cualquier módulo: preparar no cambia nada, confirmar hace una sola vez lo que se enseñó, y solo lo hace
 * el cliente al que se le enseñó, en un turno posterior. Los teléfonos son del rango reservado para ficción.
 */
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { BASE_MIGRATIONS } from '../src/base-migrations'
import { createClientDoor, type ClientDoor } from '../src/client-door'
import { createClientKey } from '../src/client-keys'
import { MAX_TOOL_DESCRIPTION, OperationRefused, sweepProposals } from '../src/client-operations'
import { migrate, readMigrations } from '../src/migrations'
import { createModuleServer } from '../src/server'
import { isUniqueViolation } from '../src/store'
import { testClient } from '../src/testing/client-door'

const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
assert.ok(ownerUrl && runtimeUrl, 'Ejecuta con `npm run test:db`')
const runtimeRole = decodeURIComponent(new URL(runtimeUrl).username)
const SCHEMA = 'desk_cases', MARTA = '+447700900123', JORGE = '+447700900456', TWINS = '+447700900200'
const root = mkdtempSync(join(tmpdir(), 'dvi-operations-'))
writeFileSync(join(root, '0001_domain.sql'), `CREATE TABLE bookings (tenant_id text NOT NULL, company_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, phone text NOT NULL, slot text NOT NULL, name text NOT NULL, price int NOT NULL, cancelled boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX one_per_slot ON bookings (tenant_id, company_id, slot) WHERE NOT cancelled;
CREATE TABLE prices (tenant_id text NOT NULL, company_id text NOT NULL, price int NOT NULL);
CREATE TABLE people (tenant_id text NOT NULL, company_id text NOT NULL, ref text NOT NULL, phone text);`)
const migrations = readMigrations(root)
const pool = new pg.Pool({ connectionString: runtimeUrl, max: 5, options: `-c search_path=${SCHEMA}` })
const owner = new pg.Pool({ connectionString: ownerUrl, max: 1, options: `-c search_path=${SCHEMA}` })

/** Lo último que recibió `run`, y un modo de fallar a propósito. */
let received: Record<string, unknown> | undefined, sabotage: 'none' | 'crash' | 'commit' | 'bad outcome' | 'unavailable' = 'none'
const door: ClientDoor = {
  queries: [{ name: 'desk_cases_status', audience: 'anyone', description: 'Whether the app is connected.', run: async () => ({ connected: true }) }],
  customerCandidates: async ({ db, scope, lastDigits }) => (await db.query<{ ref: string; phone: string }>(
    "SELECT ref, phone FROM people WHERE tenant_id = $1 AND company_id = $2 AND phone LIKE '%' || $3", [scope.tenantId, scope.companyId, lastDigits])).rows,
  operations: [
    {
      name: 'booking', description: 'Books a slot.', required: ['slot'],
      properties: { slot: { type: 'string', description: 'The slot.' }, name: { type: 'string', description: 'The name.' } },
      run: async ({ db, scope, args, phone, customer }) => {
        received = { args, phone, customer, scope }
        if (!args.name) throw new OperationRefused('contact_required', 'Ask for a name.', { fields: [{ field: 'name', code: 'required' }] })
        const { rows: [{ price }] } = await db.query<{ price: number }>('SELECT price FROM prices WHERE tenant_id = $1 AND company_id = $2', [scope.tenantId, scope.companyId])
        try {
          await db.query('INSERT INTO bookings(tenant_id, company_id, phone, slot, name, price) VALUES ($1, $2, $3, $4, $5, $6)', [scope.tenantId, scope.companyId, phone, args.slot, args.name, price])
        } catch (error) {
          if (isUniqueViolation(error)) throw new OperationRefused('slot_taken', 'That slot is taken.')
          throw error
        }
        if (sabotage === 'crash') throw new Error('sql privado')
        if (sabotage === 'commit') await db.query('COMMIT')
        if (sabotage === 'unavailable') throw new OperationRefused('unavailable', 'x')
        if (sabotage === 'bad outcome') return { terms: '', result: {} }
        return { terms: `Slot ${args.slot} for ${args.name}: ${price} €.`, termsData: { slot: args.slot, price }, result: { slot: args.slot, name: args.name } }
      },
    },
    {
      name: 'cancellation', description: 'Cancels a booking.', required: ['slot'], destructive: true, properties: { slot: { type: 'string', description: 'The slot.' } },
      run: async ({ db, scope, args, phone }) => {
        const { rowCount } = await db.query('UPDATE bookings SET cancelled = true WHERE tenant_id = $1 AND company_id = $2 AND phone = $3 AND slot = $4 AND NOT cancelled', [scope.tenantId, scope.companyId, phone, args.slot])
        if (!rowCount) throw new OperationRefused('not_found', 'This customer has no such booking.')
        return { terms: `Cancel slot ${args.slot}.`, result: { slot: args.slot, cancelled: true } }
      },
    },
  ],
}
/** Abre todas las conexiones del pool: con una sola abierta, lo que se lanza «a la vez» iría en fila y no competiría. */
const warm = () => Promise.all(Array.from({ length: 5 }, () => pool.query('SELECT pg_sleep(0.05)')))
let server: Server, baseUrl = ''
const keys: Record<string, string> = {}
const failures: string[] = []

before(async () => {
  await migrate({ ownerUrl, runtimeRole, schema: SCHEMA, migrations, baseMigrations: BASE_MIGRATIONS })
  await owner.query(`INSERT INTO prices VALUES ('demo', '1', 20), ('demo', '2', 30)`)
  await owner.query(`INSERT INTO people VALUES ('demo', '1', 'c-marta', '${MARTA}'), ('demo', '1', 'c-twin-a', '${TWINS}'), ('demo', '1', 'c-twin-b', '${TWINS}')`)
  for (const [name, company, verifiesPhone, tenant] of [['one', '1', true, 'demo'], ['two', '2', true, 'demo'], ['other', '1', true, 'other'], ['muse', '1', false, 'demo']] as const) {
    keys[name] = (await createClientKey(ownerUrl, SCHEMA, { tenant, company, caller: verifiesPhone ? 'whatsapp' : 'muse', verifiesPhone })).key
  }
  server = createModuleServer({ routes: [], handlers: {} }, { clientDoor: createClientDoor(door, { schema: SCHEMA, database: () => pool, onFailure: (_, tool) => failures.push(tool) }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  sabotage = 'none'; received = undefined; failures.length = 0
  await owner.query('TRUNCATE bookings, base_client_proposals')
  await owner.query("UPDATE prices SET price = 20 WHERE company_id = '1'")
})
after(async () => { server?.closeAllConnections(); server?.close(); await pool.end(); await owner.end(); rmSync(root, { recursive: true, force: true }) })

interface Turn { key?: string; phone?: string; conversation?: string; turn: string; attempt?: number; since?: string; headers?: Record<string, string | undefined> }
async function rpc(method: string, params: unknown, { key = 'one', phone = MARTA, conversation = 'c-1', turn, attempt, since, headers }: Turn) {
  const all: Record<string, string | undefined> = {
    authorization: `Bearer ${keys[key]}`, 'content-type': 'application/json', channel: 'whatsapp', 'contact-verification': 'phone', 'contact-phone': phone,
    'conversation-id': conversation, 'turn-id': turn, 'turn-attempt': attempt === undefined ? undefined : String(attempt), 'context-since': since, ...headers,
  }
  const reply = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined)), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const body = await reply.json()
  return { status: reply.status, retryAfter: reply.headers.get('retry-after'), body, result: body.result, answer: body.result?.structuredContent, error: body.result?.isError ? body.result.structuredContent.error : undefined }
}
const call = (tool: string, args: Record<string, string>, turn: Turn) => rpc('tools/call', { name: `desk_cases_${tool}`, arguments: args }, turn)
const book = (slot: string, turn: Turn, name = 'Marta') => call('prepare_booking', { slot, name }, turn)
const pending = async (turn: Turn) => (await call('get_pending_proposal', {}, turn)).answer
const bookings = async () => (await owner.query<{ slot: string; name: string; phone: string; company_id: string; cancelled: boolean }>('SELECT company_id, phone, slot, name, cancelled FROM bookings ORDER BY id')).rows
/** Las frases, enteras: el agente decide con ellas qué hacer, y cambiar una es cambiar lo que hace. */
const NEXT = 'Nothing is done yet. If someone from the business has already told the customer that this is not possible, do not show it or ask them to confirm it: tell them so, offer what is possible and end your turn. Otherwise show the customer these terms, whole and translated into the language they write in, ask whether they confirm them and end your turn.'
const NONE_PENDING = 'There is no such proposal pending in this conversation, so nothing was done now. It may have been done before: look at what the customer has before preparing it again, and ask for a new yes.'
const OTHER_PENDING = 'That proposal_id is not the one of the proposal pending in this conversation, or this is not the tool that confirms it, so nothing was done now. Call desk_cases_get_pending_proposal and look at its terms. If they are the ones the customer has just accepted, copy its whole proposal_id and confirm it in this same turn. If they are not, show them to the customer, ask whether they confirm them and end your turn.'
const notFound = (message: string) => ({ code: 'proposal_not_found', message })
const UNKNOWN = `prp_${'0'.repeat(24)}`
const age = (interval: string) => owner.query(`UPDATE base_client_proposals SET prepared_at = prepared_at - $1::interval, confirmed_at = confirmed_at - $1::interval, expires_at = expires_at - $1::interval`, [interval])

test('preparar enseña las condiciones y no cambia nada; el «sí», en otro turno, lo hace, y la reserva es la que se enseñó', async () => {
  const prepared = await book('10:00', { turn: 't1' })
  assert.equal(prepared.status, 200); assert.equal(prepared.result.isError, false)
  const { proposal_id: id, expires_at: expires, next, ...rest } = prepared.answer
  assert.deepEqual(rest, { kind: 'booking', terms: 'Slot 10:00 for Marta: 20 €.', terms_data: { slot: '10:00', price: 20 } })
  assert.match(id, /^prp_[0-9a-f]{24}$/); assert.equal(next, NEXT)
  assert.equal((await pending({ turn: 't1' })).pending.next, NEXT, 'y al volver a mirarla')
  assert.ok(Math.abs(Date.parse(expires) - Date.now() - 2 * 3_600_000) < 10_000, 'vale dos horas')
  assert.deepEqual(received, { args: { slot: '10:00', name: 'Marta' }, phone: MARTA, customer: 'c-marta', scope: { tenantId: 'demo', companyId: '1' } })
  assert.deepEqual(await bookings(), [], 'preparar no deja nada')
  assert.deepEqual(await pending({ turn: 't2' }), { pending: prepared.answer, last_result: null })
  const confirmed = await call('confirm_booking', { proposal_id: id }, { turn: 't2' })
  assert.deepEqual(confirmed.answer, { done: true, kind: 'booking', proposal_id: id, result: { slot: '10:00', name: 'Marta' } })
  assert.deepEqual(await bookings(), [{ company_id: '1', phone: MARTA, slot: '10:00', name: 'Marta', cancelled: false }])
  assert.deepEqual(await pending({ turn: 't3' }), { pending: null, last_result: confirmed.answer })
})

test('confirmar dos veces no reserva dos veces: ni repetida, ni en otro turno, ni a la vez, ni si después se prepara otra cosa', async () => {
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  await warm()
  const together = await Promise.all(Array.from({ length: 6 }, () => call('confirm_booking', { proposal_id }, { turn: 't2' })))
  assert.ok(together.every(reply => reply.status === 200 && reply.answer.done === true)); assert.equal(new Set(together.map(reply => JSON.stringify(reply.answer))).size, 1)
  await book('11:00', { turn: 't3' })
  assert.deepEqual((await call('confirm_booking', { proposal_id }, { turn: 't3' })).answer, together[0].answer)
  assert.equal((await bookings()).length, 1)
  // Pasado el día, ya no se recuerda, y tampoco se repite.
  await age('1 day')
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't4' })).error.code, 'proposal_not_found')
  assert.equal((await bookings()).length, 1)
})

test('no se confirma en el turno que preparó, ni se preparan dos cosas en un turno; repetir la misma llamada da la misma propuesta', async () => {
  const first = await book('10:00', { turn: 't1' })
  assert.equal((await call('confirm_booking', { proposal_id: first.answer.proposal_id }, { turn: 't1' })).error.code, 'confirmation_same_turn')
  assert.deepEqual((await call('prepare_booking', { name: 'Marta', slot: '10:00' }, { turn: 't1' })).answer, first.answer, 'los mismos argumentos en otro orden')
  for (const other of [await book('11:00', { turn: 't1' }), await call('prepare_cancellation', { slot: '10:00' }, { turn: 't1' })]) assert.equal(other.error.code, 'proposal_same_turn')
  assert.deepEqual((await pending({ turn: 't1' })).pending, first.answer, 'la primera sigue')
  assert.deepEqual(await bookings(), [])
})

test('preparar otra cosa en otro turno retira la anterior, también si se rechaza; un rechazo no ocupa el turno', async () => {
  await owner.query("INSERT INTO bookings(tenant_id, company_id, phone, slot, name, price) VALUES ('demo', '1', $1, '11:00', 'Jorge', 20)", [JORGE])
  const ten = await book('10:00', { turn: 't1' })
  const taken = await book('11:00', { turn: 't2' })
  assert.equal(taken.result.isError, true); assert.equal(taken.error.code, 'slot_taken')
  assert.match(taken.error.message, /^That slot is taken\. Any earlier proposal in this conversation is no longer pending\.$/)
  assert.equal((await call('confirm_booking', { proposal_id: ten.answer.proposal_id }, { turn: 't3' })).error.code, 'proposal_not_found', 'el «sí» a las diez ya no vale')
  assert.equal((await book('12:00', { turn: 't2' })).result.isError, false)
  // Los datos que faltan llegan con el rechazo; unos argumentos que no casan ni se evalúan ni retiran nada.
  assert.equal((await rpc('tools/call', { name: 'desk_cases_prepare_booking', arguments: { hour: '10' } }, { turn: 't3' })).body.error.code, -32602)
  assert.equal((await rpc('tools/call', { name: 'desk_cases_prepare_booking', arguments: { slot: 'a\0b' } }, { turn: 't3' })).body.error.code, -32602)
  assert.equal((await pending({ turn: 't3' })).pending.terms_data.slot, '12:00')
  assert.deepEqual((await call('prepare_booking', { slot: '13:00' }, { turn: 't3' })).error.fields, [{ field: 'name', code: 'required' }])
})

test('si las condiciones cambian, no se hace nada y hay que volver a preguntar; si la hora se ocupa, tampoco', async () => {
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  await owner.query("UPDATE prices SET price = 25 WHERE company_id = '1'")
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).error.code, 'terms_changed')
  assert.deepEqual(await bookings(), [])
  // La propuesta sigue viva: si el precio vuelve, el mismo «sí» vale.
  await owner.query("UPDATE prices SET price = 20 WHERE company_id = '1'")
  await owner.query("INSERT INTO bookings(tenant_id, company_id, phone, slot, name, price) VALUES ('demo', '1', $1, '10:00', 'Jorge', 20)", [JORGE])
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).error.code, 'slot_taken')
  await owner.query('UPDATE bookings SET cancelled = true')
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).answer.done, true)
})

test('una propuesta es de su cliente, su conversación, su empresa y su operación', async () => {
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  for (const [label, turn, tool] of [
    ['otro teléfono', { turn: 't2', phone: JORGE }, 'confirm_booking'], ['otra conversación', { turn: 't2', conversation: 'c-2' }, 'confirm_booking'],
    ['otra empresa', { turn: 't2', key: 'two' }, 'confirm_booking'], ['otra operación', { turn: 't2' }, 'confirm_cancellation'],
  ] as const) {
    assert.equal((await call(tool, { proposal_id }, turn)).error.code, 'proposal_not_found', label)
    if (label !== 'otra operación') assert.deepEqual(await pending(turn), { pending: null, last_result: null }, label)
  }
  assert.equal((await call('confirm_booking', { proposal_id: `prp_${'0'.repeat(24)}` }, { turn: 't2' })).error.code, 'proposal_not_found')
  assert.deepEqual(await bookings(), [])
  // Y otra persona no cancela lo de esta.
  await call('confirm_booking', { proposal_id }, { turn: 't2' })
  assert.equal((await call('prepare_cancellation', { slot: '10:00' }, { turn: 't1', phone: JORGE, conversation: 'c-9' })).error.code, 'not_found')
  const cancel = await call('prepare_cancellation', { slot: '10:00' }, { turn: 't3' })
  assert.equal((await bookings())[0].cancelled, false)
  assert.deepEqual((await call('confirm_cancellation', { proposal_id: cancel.answer.proposal_id }, { turn: 't4' })).answer.result, { slot: '10:00', cancelled: true })
  assert.equal((await bookings())[0].cancelled, true)
})

test('con una propuesta viva, un identificador que no es el suyo no hace nada y dice dónde mirar; con el bueno, se confirma en el mismo turno', async () => {
  const { answer } = await book('10:00', { turn: 't1' })
  const id: string = answer.proposal_id
  // Ni el que solo se parece: una cifra cambiada, cortado, en mayúsculas o con un espacio.
  const near = [`${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`, id.slice(0, -1), id.toUpperCase(), `${id} `, id.replace('prp_', ''), UNKNOWN]
  for (const proposal_id of near) {
    const reply = await call('confirm_booking', { proposal_id }, { turn: 't2' })
    assert.equal(reply.result.isError, true, proposal_id); assert.deepEqual(reply.error, notFound(OTHER_PENDING), proposal_id)
    assert.ok(!JSON.stringify(reply.body).includes(id.replace('prp_', '')), 'no lleva el identificador de la viva')
  }
  // El suyo con la herramienta de otra operación, tampoco.
  assert.deepEqual((await call('confirm_cancellation', { proposal_id: id }, { turn: 't2' })).error, notFound(OTHER_PENDING))
  assert.deepEqual(await bookings(), [])
  // La viva sigue como estaba, y haciendo lo que dice la frase el «sí» del cliente vale.
  const { pending: live } = await pending({ turn: 't2' })
  assert.deepEqual(live, answer)
  assert.equal((await call('confirm_booking', { proposal_id: live.proposal_id }, { turn: 't2' })).answer.done, true)
  assert.equal((await bookings()).length, 1)
})

test('el identificador de una propuesta retirada, con otra viva, tampoco la confirma; ni seguir la frase en el turno que la preparó', async () => {
  const ten = await book('10:00', { turn: 't1' }), eleven = await book('11:00', { turn: 't2' })
  assert.deepEqual((await call('confirm_booking', { proposal_id: ten.answer.proposal_id }, { turn: 't2' })).error, notFound(OTHER_PENDING))
  assert.equal((await call('confirm_booking', { proposal_id: eleven.answer.proposal_id }, { turn: 't2' })).error.code, 'confirmation_same_turn')
  assert.deepEqual((await call('confirm_booking', { proposal_id: ten.answer.proposal_id }, { turn: 't3' })).error, notFound(OTHER_PENDING))
  assert.deepEqual(await bookings(), [])
})

test('sin una propuesta viva, la frase de siempre: sin preparar nada, ya confirmada, anterior a Context-Since o caducada', async () => {
  const unknown = async (turn: Turn) => (await call('confirm_booking', { proposal_id: UNKNOWN }, turn)).error
  assert.deepEqual(await unknown({ turn: 't1' }), notFound(NONE_PENDING), 'sin preparar nada')
  const ten = await book('10:00', { turn: 't1' })
  await call('confirm_booking', { proposal_id: ten.answer.proposal_id }, { turn: 't2' })
  assert.deepEqual(await unknown({ turn: 't3' }), notFound(NONE_PENDING), 'ya confirmada')
  const eleven = await book('11:00', { turn: 't3' })
  const since = new Date(Date.now() + 1000).toISOString()
  for (const proposal_id of [UNKNOWN, eleven.answer.proposal_id]) assert.deepEqual((await call('confirm_booking', { proposal_id }, { turn: 't4', since })).error, notFound(NONE_PENDING), 'anterior a Context-Since')
  assert.deepEqual(await unknown({ turn: 't4' }), notFound(OTHER_PENDING), 'la misma, sin esa cabecera, sí está viva')
  await age('2 hours')
  assert.deepEqual(await unknown({ turn: 't4' }), notFound(NONE_PENDING), 'caducada')
})

test('la propuesta viva de otra conversación, otro teléfono, otra empresa u otra instancia no se nota: la frase de siempre', async () => {
  const { answer: { proposal_id: id } } = await book('10:00', { turn: 't1' })
  for (const [label, turn] of [
    ['otra conversación', { turn: 't2', conversation: 'c-2' }], ['otro teléfono', { turn: 't2', phone: JORGE }], ['otra empresa', { turn: 't2', key: 'two' }],
    ['otra instancia, con la misma empresa', { turn: 't2', key: 'other' }],
  ] as const) {
    for (const proposal_id of [UNKNOWN, id]) assert.deepEqual((await call('confirm_booking', { proposal_id }, turn)).error, notFound(NONE_PENDING), label)
  }
  assert.deepEqual((await call('confirm_booking', { proposal_id: UNKNOWN }, { turn: 't2' })).error, notFound(OTHER_PENDING), 'y a su cliente, la otra')
  assert.deepEqual(await bookings(), [])
})

test('caducan: la propuesta a las dos horas, y nada de lo dicho antes de Context-Since vale', async () => {
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  await age('2 hours')
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).error.code, 'proposal_expired')
  assert.equal((await pending({ turn: 't2' })).pending, null)
  // Una persona del negocio interviene después de preparar: ese «sí» ya no es a nuestras condiciones.
  const again = await book('10:00', { turn: 't2' })
  const since = new Date(Date.now() + 1000).toISOString()
  assert.equal((await call('confirm_booking', { proposal_id: again.answer.proposal_id }, { turn: 't3', since })).error.code, 'proposal_not_found')
  assert.equal((await pending({ turn: 't3', since })).pending, null)
  assert.deepEqual(await bookings(), [])
  assert.equal((await call('confirm_booking', { proposal_id: again.answer.proposal_id }, { turn: 't3', since: '2026-01-01T00:00:00.123456+00:00' })).answer.done, true)
})

test('lo que preparó un intento que no llegó al cliente se retira: con tools/list, con otra llamada, y también para el turno siguiente', async () => {
  const lost = await book('10:00', { turn: 't1' })
  assert.equal((await rpc('tools/list', {}, { turn: 't1', attempt: 2 })).status, 200)
  assert.equal((await call('confirm_booking', { proposal_id: lost.answer.proposal_id }, { turn: 't2' })).error.code, 'proposal_not_found')
  const second = await book('10:00', { turn: 't3' })
  // Se retira aunque la llamada del intento nuevo acabe en rechazo.
  assert.equal((await call('confirm_booking', { proposal_id: second.answer.proposal_id }, { turn: 't3', attempt: 2 })).error.code, 'proposal_not_found')
  assert.equal((await call('confirm_booking', { proposal_id: second.answer.proposal_id }, { turn: 't4' })).error.code, 'proposal_not_found')
  // Y el intento nuevo puede preparar otra cosa en el mismo turno.
  await book('10:00', { turn: 't5' })
  const other = await book('11:00', { turn: 't5', attempt: 2 })
  assert.equal(other.answer.terms_data.slot, '11:00')
  assert.equal((await call('confirm_booking', { proposal_id: other.answer.proposal_id }, { turn: 't6' })).answer.done, true)
  assert.deepEqual((await bookings()).map(row => row.slot), ['11:00'])
})

test('las operaciones solo se ofrecen a quien puede llevarlas hasta el final; Muse ve lo de siempre', async () => {
  const names = async (turn: Turn) => (await rpc('tools/list', {}, turn)).result.tools.map((tool: { name: string }) => tool.name.replace('desk_cases_', ''))
  const all = ['status', 'get_pending_proposal', 'prepare_booking', 'confirm_booking', 'prepare_cancellation', 'confirm_cancellation']
  assert.deepEqual(await names({ turn: 't1' }), all)
  const muse = { key: 'muse', turn: 't1', headers: { channel: 'muse', 'contact-verification': 'app_connection', 'contact-address': `muse:${'a1'.repeat(16)}` } }
  assert.deepEqual(await names({ ...muse, headers: { ...muse.headers, 'turn-id': undefined, 'conversation-id': undefined } }), ['status'])
  assert.deepEqual(await names(muse), ['status'], 'aunque mande el turno: no trae un teléfono verificado')
  for (const missing of ['turn-id', 'conversation-id', 'contact-phone']) assert.deepEqual(await names({ turn: 't1', headers: { [missing]: undefined } }), ['status'], missing)
  // Las anotaciones: con ellas decide quien llama si algo escribe y si se puede repetir.
  const { tools } = (await rpc('tools/list', {}, { turn: 't1' })).result
  const hints = Object.fromEntries(tools.map((tool: { name: string; annotations: Record<string, boolean> }) => [tool.name.replace('desk_cases_', ''), [tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint]]))
  assert.deepEqual(hints, { status: [true, undefined, undefined], get_pending_proposal: [true, false, true], prepare_booking: [true, false, true], confirm_booking: [false, false, true], prepare_cancellation: [true, false, true], confirm_cancellation: [false, true, true] })
  assert.deepEqual(tools[3].inputSchema.required, ['proposal_id']); assert.deepEqual(Object.keys(tools[3].inputSchema.properties), ['proposal_id'])
  assert.ok(tools.every((tool: { description: string }) => tool.description.length <= MAX_TOOL_DESCRIPTION), 'ninguna llega cortada al agente')
  // Y llamarlas sin poder no hace nada, y se dice.
  const refused = await call('prepare_booking', { slot: '10:00', name: 'x' }, muse)
  assert.equal(refused.error.code, 'forbidden'); assert.equal(refused.error.reason, 'channel')
  for (const [headers, field, code] of [[{ 'turn-id': undefined }, 'Turn-Id', 'required'], [{ 'conversation-id': undefined }, 'Conversation-Id', 'required'], [{ 'turn-id': 'x'.repeat(129) }, 'Turn-Id', 'invalid'],
    [{ 'turn-attempt': '0' }, 'Turn-Attempt', 'invalid'], [{ 'turn-attempt': 'dos' }, 'Turn-Attempt', 'invalid'], [{ 'context-since': 'ayer' }, 'Context-Since', 'invalid'], [{ 'context-since': '2026-13-45T00:00:00Z' }, 'Context-Since', 'invalid']] as const) {
    const reply = await book('10:00', { turn: 't1', headers })
    assert.equal(reply.error.code, 'validation_failed', field); assert.deepEqual(reply.error.fields, [{ field, code }])
  }
  assert.equal(received, undefined, 'el módulo no se entera')
})

test('un cliente nuevo puede reservar; con dos fichas con el mismo teléfono, no se adivina', async () => {
  assert.equal((await book('10:00', { turn: 't1', phone: JORGE }, 'Jorge')).result.isError, false)
  assert.equal(received?.customer, null); assert.equal(received?.phone, JORGE)
  received = undefined
  assert.equal((await book('10:00', { turn: 't1', phone: TWINS })).error.code, 'customer_ambiguous')
  assert.equal(received, undefined)
})

test('dos clientes que confirman la misma hora a la vez: una reserva y un «ocupada»', async () => {
  const one = await book('10:00', { turn: 't1' }), two = await book('10:00', { turn: 't1', phone: JORGE, conversation: 'c-2' }, 'Jorge')
  await warm()
  const replies = await Promise.all([call('confirm_booking', { proposal_id: one.answer.proposal_id }, { turn: 't2' }), call('confirm_booking', { proposal_id: two.answer.proposal_id }, { turn: 't2', phone: JORGE, conversation: 'c-2' })])
  assert.deepEqual(replies.map(reply => reply.error?.code ?? 'done').sort(), ['done', 'slot_taken'])
  assert.equal((await bookings()).length, 1)
})

test('un fallo es un 503 con Retry-After, sin detalles y sin nada hecho; repetirlo funciona. El módulo no puede cerrar la transacción', async () => {
  for (const mode of ['crash', 'commit', 'bad outcome', 'unavailable'] as const) {
    sabotage = mode
    const reply = await book('10:00', { turn: 't1' })
    assert.equal(reply.status, 503, mode); assert.equal(reply.retryAfter, '2'); assert.equal(reply.body.error, 'unavailable'); assert.doesNotMatch(JSON.stringify(reply.body), /privado/)
    assert.deepEqual(await bookings(), [], mode)
  }
  sabotage = 'none'
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  for (const mode of ['crash', 'commit'] as const) {
    sabotage = mode
    assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).status, 503, mode)
    assert.deepEqual(await bookings(), [], mode)
  }
  sabotage = 'none'
  assert.equal((await call('confirm_booking', { proposal_id }, { turn: 't2' })).answer.done, true)
  assert.deepEqual(failures.map(tool => tool.replace(`${SCHEMA}_`, '')), [...Array(4).fill('prepare_booking'), ...Array(2).fill('confirm_booking')], 'cada fallo, con su herramienta')
})

test('en la base no queda el teléfono, ni lo que dijo el cliente después de confirmar; lo caducado se borra con el rol de ejecución', async () => {
  const { answer: { proposal_id } } = await book('10:00', { turn: 't1' })
  const rows = async () => (await owner.query('SELECT * FROM base_client_proposals')).rows
  assert.doesNotMatch(JSON.stringify(await rows()), /7700900123/)
  await call('confirm_booking', { proposal_id }, { turn: 't2' })
  const [row] = await rows()
  assert.deepEqual([row.args, row.terms, row.terms_data], [null, null, null])
  await book('12:00', { turn: 't3' })
  assert.equal((await sweepProposals(pool)).rowCount, 0)
  await age('3 hours')
  assert.equal((await sweepProposals(pool)).rowCount, 1, 'la propuesta sin confirmar')
  await age('22 hours')
  assert.equal((await sweepProposals(pool)).rowCount, 1, 'el resultado, al día')
  // El permiso de borrar es solo para esa tabla.
  for (const table of ['bookings', 'base_client_keys', 'base_migrations', 'migrations']) await assert.rejects(pool.query(`DELETE FROM ${table}`), (e: unknown) => (e as { code?: string }).code === '42501', table)
})

test('el cliente de prueba de los módulos va por la entrada de verdad, y enseña el error que la respuesta calla', async () => {
  const scope = { tenantId: 'demo', companyId: '1' }, options = { door, schema: SCHEMA, ownerUrl, pool, scope }
  const marta = await testClient({ ...options, phone: MARTA }), muse = await testClient(options)
  assert.deepEqual(await muse.tools(), ['desk_cases_status']); assert.equal((await marta.tools()).length, 6)
  assert.deepEqual(await muse.call('desk_cases_status'), { connected: true })
  const { proposal_id } = await marta.call('desk_cases_prepare_booking', { slot: '10:00', name: 'Marta' }) as { proposal_id: string }
  assert.equal((await marta.call('desk_cases_confirm_booking', { proposal_id }) as { error: { code: string } }).error.code, 'confirmation_same_turn')
  marta.nextMessage()
  assert.equal((await marta.call('desk_cases_confirm_booking', { proposal_id })).done, true)
  assert.equal((await bookings()).length, 1)
  marta.nextMessage(); sabotage = 'crash'
  await assert.rejects(marta.call('desk_cases_prepare_booking', { slot: '11:00', name: 'Marta' }), /sql privado/)
  await assert.rejects(marta.call('desk_cases_prepare_booking', { hour: '11:00' }), /-32602/)
})
