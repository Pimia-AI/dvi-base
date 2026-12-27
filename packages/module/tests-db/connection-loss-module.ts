import { setTimeout as sleep } from 'node:timers/promises'
import { json, modulePool, readManifest, startModule, withModule, type ClientDatabase, type Handler, type ModuleSession } from '../src/index'
/**
 * El módulo de `connection-loss.test.ts`, que lo compila y lo arranca como proceso: con `startModule`, el `modulePool` de
 * verdad y la entrada de clientes. Cada trabajo se para en medio cuando la prueba lo pide en la tabla `pauses`, y así da
 * tiempo a cortarle la conexión: dentro de una sentencia (`statement`, esperando un cerrojo que tiene la prueba) o entre
 * dos (`between`).
 */
const manifest = readManifest({ owner: 'dvi-base', key: 'connection-loss', name: 'Cortes de conexión', schema: 'connection_loss' })
const LOCK = 'SELECT pg_advisory_xact_lock(4242)'

async function pause(db: ClientDatabase): Promise<void> {
  const mode = (await db.query<{ mode: string }>('SELECT mode FROM pauses')).rows[0]?.mode
  if (mode === 'statement') await db.query(LOCK)
  // La espera va por otra conexión: la del trabajo se queda sin nada en marcha.
  if (mode === 'between') while ((await modulePool().query("SELECT 1 FROM pauses WHERE mode = 'between'")).rowCount) await sleep(20)
}
const count = async (db: ClientDatabase) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM bookings')).rows[0].n

/** Una ruta del módulo que coge su propia conexión, y otra que usa el pool sin cogerla, como los repositorios de ejemplo. */
const session = async () => ({ tenantId: 'demo', companyId: '1', scopes: [] as string[] }) as unknown as ModuleSession
const own: Handler = request => withModule(request, { session }, async () => {
  const client = await modulePool().connect()
  let failure: Error | undefined
  try { await pause(client); return json({ bookings: await count(client) }) } catch (error) { failure = error as Error; throw error } finally { client.release(failure) }
})
const pooled: Handler = request => withModule(request, { session }, async () => {
  if ((await modulePool().query("SELECT 1 FROM pauses WHERE mode = 'statement'")).rowCount) await modulePool().query(LOCK)
  return json({ bookings: await count(modulePool()) })
})

startModule({
  manifest,
  routes: [{ name: 'own', path: '/api/own', methods: ['GET'] }, { name: 'pooled', path: '/api/pooled', methods: ['GET'] }],
  handlers: { own: { GET: own }, pooled: { GET: pooled } },
  clientDoor: {
    queries: [{
      name: 'connection_loss_bookings', audience: 'anyone', description: 'How many bookings there are.',
      run: async ({ db }) => { await pause(db); return { bookings: await count(db) } },
    }],
    operations: [{
      name: 'booking', description: 'Books a slot.', properties: { slot: { type: 'string', description: 'The slot.' } }, required: ['slot'],
      // Se para con la reserva ya escrita y sin guardar: si algo quedara a medias, se vería. Nada impide apuntarla dos veces, a propósito.
      run: async ({ db, scope, args }) => {
        await db.query('INSERT INTO bookings(tenant_id, company_id, slot) VALUES ($1, $2, $3)', [scope.tenantId, scope.companyId, args.slot])
        await pause(db)
        return { terms: `Slot ${args.slot}.`, result: { slot: args.slot, bookings: await count(db) } }
      },
    }],
  },
})
