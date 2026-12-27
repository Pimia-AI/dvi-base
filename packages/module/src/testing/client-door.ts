import type pg from 'pg'
import { createClientDoor, type ClientAnswer, type ClientDoor } from '../client-door'
import { createClientKey } from '../client-keys'
import type { Scope } from '../store'
/**
 * Un cliente de prueba para las pruebas de base de datos de un módulo. Pregunta y hace operaciones por la entrada de
 * verdad (la clave, quién pregunta, preparar y confirmar), como un conector que conoce su teléfono: así la prueba del
 * módulo no copia a mano las reglas de la base.
 *
 * Antes hay que migrar con `baseMigrations: BASE_MIGRATIONS`, como hace `node server.cjs migrate`.
 */
export { BASE_MIGRATIONS } from '../base-migrations'

export interface TestClientOptions {
  door: ClientDoor
  schema: string
  /** El rol propietario, para crear la clave de la empresa. */
  ownerUrl: string
  /** El del rol de ejecución, con el esquema del módulo en su `search_path`. */
  pool: pg.Pool
  scope: Scope
  /** El teléfono verificado, en forma internacional. Sin él, pregunta como Muse: con una conexión y sin teléfono. */
  phone?: string
}
export interface TestClient {
  /** Los nombres de lo que se le ofrece. */
  tools(): Promise<string[]>
  /** La respuesta; si una operación se rechaza, `{ error: { code, … } }`. Unos argumentos que no casan o un fallo del módulo lanzan. */
  call(tool: string, args?: Record<string, string>): Promise<ClientAnswer>
  /** El cliente dice que sí: confirma lo preparado, con lo que pide la entrada. Para otras palabras (un cambio, una cifra), `call` con los tres argumentos. */
  confirm(tool: string, proposalId: string): Promise<ClientAnswer>
  /**
   * El cliente escribe otra vez: empieza otro turno. Es el único en el que se puede confirmar lo que se preparó en el
   * anterior. Cuentan todos, como con un conector: también uno en el que el agente solo consulta, o no pide nada.
   */
  nextMessage(): void
}

export async function testClient({ door, schema, ownerUrl, pool, scope, phone }: TestClientOptions): Promise<TestClient> {
  const { id, key } = await createClientKey(ownerUrl, schema, { tenant: scope.tenantId, company: scope.companyId, caller: 'test', verifiesPhone: phone !== undefined })
  let failure: unknown, turn = 1
  const handler = createClientDoor(door, { schema, database: () => pool, onFailure: error => { failure = error } })
  const identity: Record<string, string> = phone === undefined ? { 'contact-verification': 'app_connection' } : { 'contact-verification': 'phone', 'contact-phone': phone }
  async function rpc(now: number, method: string, params?: unknown): Promise<Record<string, unknown>> {
    failure = undefined
    const response = await handler(new Request('http://module.invalid/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', channel: 'test', 'contact-address': `test:${id}`, 'conversation-id': `test-${id}`, 'turn-id': `turn-${now}`, ...identity },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), {})
    if (failure) throw failure
    const body = await response.json() as { result?: Record<string, unknown>; error?: unknown }
    if (!body.result) throw new Error(`${method}: ${response.status} ${JSON.stringify(body.error)}`)
    return body.result
  }
  /**
   * Como un conector: `tools/list` antes de la primera petición de cada turno, y en orden. Los turnos en los que no se ha
   * pedido nada también lo mandan, justo antes que el siguiente. Dos llamadas a la vez esperan al mismo comienzo.
   */
  let started = 0, starting: Promise<void> = Promise.resolve()
  const inTurn = async (method: string, params?: unknown): Promise<Record<string, unknown>> => {
    const now = turn
    starting = starting.catch(() => {}).then(async () => { while (started < now) { await rpc(started + 1, 'tools/list'); started += 1 } })
    await starting
    return rpc(now, method, params)
  }
  const call: TestClient['call'] = async (tool, args = {}) => (await inTurn('tools/call', { name: tool, arguments: args })).structuredContent as ClientAnswer
  return {
    tools: async () => ((await inTurn('tools/list')).tools as { name: string }[]).map(tool => tool.name),
    call,
    confirm: (tool, proposalId) => call(tool, { proposal_id: proposalId, customer_words: 'Sí', words_are: 'yes' }),
    nextMessage: () => { turn += 1 },
  }
}
