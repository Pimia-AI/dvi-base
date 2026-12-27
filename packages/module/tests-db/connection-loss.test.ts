/**
 * Regresión: PostgreSQL corta una conexión que el módulo está usando (se reinicia, o alguien la termina) y el proceso se
 * caía con «Unhandled 'error' event». El módulo va en un proceso aparte, compilado como en su imagen, para que una caída
 * se vea. La conexión se corta con `pg_terminate_backend`, dentro de una sentencia y entre dos. En todos los casos: 503, el
 * proceso sigue, la siguiente llamada va bien y no queda nada hecho a medias ni dos veces.
 */
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { BASE_MIGRATIONS } from '../src/base-migrations'
import { buildBundle } from '../src/build'
import { createClientKey } from '../src/client-keys'
import { migrate, readMigrations } from '../src/migrations'
import { closeModulePool, configureStore, modulePool } from '../src/store'
import { live, server, unusedPort } from '../tests/bundle-process'

const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
assert.ok(ownerUrl && runtimeUrl, 'Ejecuta con `npm run test:db`')
const SCHEMA = 'connection_loss'
const root = mkdtempSync(join(tmpdir(), 'dvi-connection-loss-'))
const migrationsDir = join(root, 'migrations'), bundle = join(root, 'server.cjs')
const owner = new pg.Client({ connectionString: ownerUrl, options: `-c search_path=${SCHEMA}` })
/** El rol de ejecución ve y termina sus propias conexiones; esta es de la prueba, no del módulo. */
const watcher = new pg.Client({ connectionString: runtimeUrl, application_name: 'connection-loss-test' })
let key = ''

before(async () => {
  mkdirSync(migrationsDir)
  writeFileSync(join(migrationsDir, '0001_domain.sql'), `CREATE TABLE bookings (tenant_id text NOT NULL, company_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, slot text NOT NULL);
CREATE TABLE pauses (mode text NOT NULL);`)
  await buildBundle(join(import.meta.dirname, 'connection-loss-module.ts'), bundle, 'production')
  await migrate({ ownerUrl, runtimeRole: decodeURIComponent(new URL(runtimeUrl).username), schema: SCHEMA, migrations: readMigrations(migrationsDir), baseMigrations: BASE_MIGRATIONS })
  key = (await createClientKey(ownerUrl, SCHEMA, { tenant: 'demo', company: '1', caller: 'whatsapp', verifiesPhone: true })).key
  await owner.connect(); await watcher.connect()
})
beforeEach(() => owner.query('TRUNCATE bookings, pauses, base_client_proposals'))
after(async () => { await owner.end(); await watcher.end(); rmSync(root, { recursive: true, force: true }) })

type Where = 'statement' | 'between'
const PLACES: [Where, string][] = [['statement', 'dentro de una sentencia'], ['between', 'entre dos sentencias']]
interface Reply { status: number; retryAfter: string | null; body: any }
interface Running {
  door(tool: string, args: Record<string, string>, turn: string): Promise<Reply>
  get(path: string): Promise<Reply>
  /** Lanza una petición, espera a que se pare, le corta la conexión (o se las corta todas al módulo) y da su respuesta. */
  cut(where: Where, request: () => Promise<Reply>, everyone?: boolean): Promise<Reply>
  /** El mismo proceso sigue contestando, y ninguna conexión del pool está rota: con más peticiones que conexiones. */
  healthy(bookings: number): Promise<void>
}

async function running(work: (module: Running) => Promise<void>): Promise<void> {
  const port = await unusedPort(), origin = `http://127.0.0.1:${port}`
  const instance = server({ PATH: process.env.PATH, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port), BUILD_REVISION: 'c'.repeat(40),
    PIMIA_BASE_URL: 'https://{tenant}.pimia.test.invalid', DATABASE_URL: runtimeUrl, MIGRATIONS_DIR: migrationsDir }, bundle)
  const reply = async (path: string, init: RequestInit = {}): Promise<Reply> => {
    try {
      const response = await fetch(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(8000) })
      return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() }
    } catch (error) {
      await Promise.race([instance.exited, sleep(500)])
      throw new Error(`El módulo no contesta (código de salida: ${instance.child.exitCode ?? 'sigue en marcha'}): ${error}\n${instance.output()}`)
    }
  }
  const module: Running = {
    door: (name, args, turn) => reply('/mcp', {
      method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: `${SCHEMA}_${name}`, arguments: args } }),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', channel: 'whatsapp', 'contact-verification': 'phone', 'contact-phone': '+447700900123', 'conversation-id': 'c-1', 'turn-id': turn },
    }),
    get: path => reply(path),
    async cut(where, request, everyone = false) {
      await owner.query('INSERT INTO pauses VALUES ($1)', [where])
      await owner.query('SELECT pg_advisory_lock(4242)')
      try {
        const answer = request()
        answer.catch(() => {}) // se mira abajo, después de cortar
        const stopped = where === 'statement' ? "wait_event = 'advisory' AND query LIKE '%pg_advisory_xact_lock(4242)%'" : "state LIKE 'idle%' AND query = 'SELECT mode FROM pauses'"
        let pid: number | undefined
        for (let i = 0; i < 200 && !pid; i++) {
          pid = (await watcher.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity WHERE application_name = 'module' AND ${stopped}`)).rows[0]?.pid
          if (!pid) await sleep(20)
        }
        assert.ok(pid, 'la petición no llegó a pararse')
        const { rows } = await watcher.query<{ done: boolean }>(`SELECT pg_terminate_backend(pid, 2000) AS done FROM pg_stat_activity WHERE application_name = 'module' AND (pid = $1 OR $2)`, [pid, everyone])
        assert.ok(rows.length >= 1 && rows.every(row => row.done), 'la conexión se ha cortado')
        await owner.query('TRUNCATE pauses')
        return await answer
      } finally {
        await owner.query('TRUNCATE pauses')
        await owner.query('SELECT pg_advisory_unlock(4242)')
      }
    },
    async healthy(bookings) {
      for (let round = 0; round < 3; round++) {
        const replies = await Promise.all(Array.from({ length: 8 }, () => module.door('bookings', {}, 't-9')))
        for (const { status, body } of replies) { assert.equal(status, 200); assert.deepEqual(body.result.structuredContent, { bookings }) }
      }
      assert.equal(instance.child.exitCode, null, instance.output()); assert.equal((await module.get('/healthz')).status, 200)
      assert.doesNotMatch(instance.output(), /Unhandled/)
    },
  }
  try {
    assert.equal(await live(port), true, instance.output())
    await work(module)
  } finally { await instance.stop() }
}
const slots = async () => (await owner.query<{ slot: string }>('SELECT slot FROM bookings ORDER BY id')).rows.map(row => row.slot)

for (const [where, label, everyone] of [...PLACES, ['statement', 'dentro de una sentencia, y a la vez todas las del módulo', true]] as [Where, string, boolean?][]) {
  test(`al confirmar, con la conexión cortada ${label}: 503, nada a medias, y repetir la confirmación lo hace una sola vez`, () => running(async module => {
    const { proposal_id } = (await module.door('prepare_booking', { slot: '10:00' }, 't-1')).body.result.structuredContent
    const confirm = () => module.door('confirm_booking', { proposal_id, customer_words: 'Sí', words_are: 'yes' }, 't-2')
    const lost = await module.cut(where, confirm, everyone)
    assert.equal(lost.status, 503); assert.equal(lost.retryAfter, '2'); assert.equal(lost.body.error, 'unavailable')
    assert.deepEqual(await slots(), [], 'la reserva escrita antes del corte se deshace')
    await module.healthy(0)
    const done = await confirm()
    assert.equal(done.status, 200); assert.equal(done.body.result.structuredContent.done, true)
    assert.deepEqual((await confirm()).body, done.body)
    assert.deepEqual(await slots(), ['10:00'])
    await module.healthy(1)
  }))
}

for (const [where, label] of PLACES) {
  test(`en una consulta, con la conexión cortada ${label}: 503, y la siguiente contesta`, () => running(async module => {
    // El 503 de una consulta va sin `Retry-After`: hoy solo lo llevan las operaciones.
    const lost = await module.cut(where, () => module.door('bookings', {}, 't-1'))
    assert.equal(lost.status, 503); assert.equal(lost.body.error, 'unavailable')
    await module.healthy(0)
  }))
  test(`en una ruta del módulo que coge su conexión, cortada ${label}: 503, y la siguiente contesta`, () => running(async module => {
    const lost = await module.cut(where, () => module.get('/api/own'))
    assert.equal(lost.status, 503); assert.equal(lost.body.error, 'unavailable')
    assert.deepEqual(await module.get('/api/own'), { status: 200, retryAfter: null, body: { bookings: 0 } })
    await module.healthy(0)
  }))
}

test('en una ruta que usa el pool sin coger la conexión, cortada dentro de la sentencia: 503, y la siguiente contesta', () => running(async module => {
  const lost = await module.cut('statement', () => module.get('/api/pooled'))
  assert.equal(lost.status, 503); assert.equal(lost.body.error, 'unavailable')
  assert.deepEqual(await module.get('/api/pooled'), { status: 200, retryAfter: null, body: { bookings: 0 } })
  await module.healthy(0)
}))

test('cada conexión lleva un solo escuchador de la base, se coja las veces que se coja', async () => {
  configureStore(SCHEMA, { DATABASE_URL: runtimeUrl })
  const pool = modulePool()
  try {
    const listening: number[] = [], used = new Set<pg.PoolClient>()
    for (let i = 0; i < 20; i++) {
      const client = await pool.connect()
      used.add(client); listening.push(client.listenerCount('error')); client.release()
      await pool.query('SELECT 1')
    }
    assert.equal(used.size, 1, 'siempre la misma conexión'); assert.deepEqual(listening, Array(20).fill(1))
  } finally { await closeModulePool() }
})
