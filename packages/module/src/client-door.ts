import { createHash } from 'node:crypto'
import type pg from 'pg'
import { json, jsonError } from './http'
import { readBearer } from './session'
import type { Handler } from './server'
import type { Scope } from './store'
/**
 * La entrada de clientes: `POST /mcp`, por donde pregunta el **cliente** del negocio desde su asistente. Hoy la usa el
 * conector de Muse; más adelante, otros canales. Es MCP por HTTP sin estado: un POST por llamada,
 * con `tools/list` y `tools/call`, y la respuesta útil en `structuredContent`. Solo existe si el módulo declara
 * consultas al arrancar (`startModule({ clientDoor })`).
 *
 * - **Quién llama** lo dice la clave (`Authorization: Bearer`), que abre una sola empresa de una instancia: de ella sale
 *   el ámbito de cada consulta. En la base solo está su huella (`base_client_keys`). Sin una válida, 401, y no se mira
 *   nada más: ni el cuerpo ni las cabeceras del canal.
 * - **Qué puede afirmar quien llama** también lo dice la clave: solo una creada con `--verifies phone` puede decir que
 *   un teléfono está verificado. Con las demás, `Contact-Verification: phone` es 403, sin ejecutar nada.
 * - **Quién pregunta** lo decide una sola función, `identifyClient`, a partir de las cabeceras que pone el conector de
 *   servidor a servidor (el modelo no las ve ni las escribe). Lo que llegue en los argumentos (un nombre, un teléfono,
 *   un código) nunca identifica a nadie.
 * - **Para quién es cada consulta** lo declara ella (`audience`), y la base lo hace cumplir antes de ejecutarla:
 *   `anyone` no recibe nada de quien pregunta; `connection`, la referencia de la conexión; `customer`, la del cliente
 *   identificado. Si falta la identidad que exige, la respuesta es `{"identified": false}` y nada más: cómo
 *   identificarse lo explica cada conector.
 * - Las consultas solo leen: se ejecutan en una transacción de solo lectura, y por eso todas se anuncian con
 *   `readOnlyHint`. Los argumentos que no casan con lo declarado son el error JSON-RPC `-32602`.
 */
export type ClientAudience = 'anyone' | 'connection' | 'customer'
export const CLIENT_AUDIENCES: readonly ClientAudience[] = ['anyone', 'connection', 'customer']
/** Un argumento de una consulta: texto, con su descripción para el asistente y su tamaño máximo (200 por defecto). */
export interface ClientQueryArgument { type: 'string'; description: string; maxLength?: number }
/** Lo que contesta una consulta: un objeto JSON, que va tal cual en `structuredContent`. */
export type ClientAnswer = Record<string, unknown>
/** La conexión de la consulta: rol de ejecución, esquema del módulo y transacción de solo lectura. */
export type ClientDatabase = Pick<pg.PoolClient, 'query'>
export interface AnyoneContext { db: ClientDatabase; scope: Scope; args: Readonly<Record<string, string>> }
export interface ConnectionContext extends AnyoneContext { /** La referencia opaca y estable de la conexión (`Contact-Address`). */ connection: string }
export interface CustomerContext extends AnyoneContext { /** La referencia del cliente identificado, la que devolvió `customerCandidates`. */ customer: string }
interface QueryShape {
  /** Empieza por el esquema del módulo y un guion bajo (`notes_…`): un negocio puede tener varias apps. */
  name: string
  /** Lo lee el asistente del cliente para decidir cuándo usarla. */
  description: string
  properties?: Readonly<Record<string, ClientQueryArgument>>
  required?: readonly string[]
}
export type ClientQuery =
  | (QueryShape & { audience: 'anyone'; run(context: AnyoneContext): Promise<ClientAnswer> })
  | (QueryShape & { audience: 'connection'; run(context: ConnectionContext): Promise<ClientAnswer> })
  | (QueryShape & { audience: 'customer'; run(context: CustomerContext): Promise<ClientAnswer> })
/** Un cliente que podría tener ese teléfono: su referencia y el teléfono tal como lo apuntó el negocio. */
export interface CustomerCandidate { ref: string; phone: string | null }
export interface CandidatesContext {
  db: ClientDatabase
  scope: Scope
  /**
   * Las seis últimas cifras del teléfono verificado: para acotar la búsqueda. La comparación exacta la hace la base. El
   * número entero no se entrega: un módulo que lo devolviera como teléfono de un candidato («arreglando» uno guardado
   * sin prefijo) identificaría a quien no es.
   */
  lastDigits: string
}
export interface ClientDoor {
  queries: readonly ClientQuery[]
  /** Cómo encontrar los clientes candidatos para un teléfono. Hace falta si alguna consulta es `customer`. */
  customerCandidates?(context: CandidatesContext): Promise<readonly CustomerCandidate[]>
}
/**
 * Quién pregunta: la conexión que vuelve y el cliente identificado, cada uno por su lado. Pueden llegar los dos (un
 * teléfono verificado por una conexión conocida), uno solo o ninguno (`{}`).
 */
export interface ClientIdentity { connection?: string; customer?: string }
export class ClientDoorError extends Error {}

/** El conector anuncia como mucho 32 consultas y no pasa respuestas de más de 64 KB. */
export const MAX_CLIENT_QUERIES = 32
export const MAX_ANSWER_BYTES = 64 * 1024
/** Las claves que emite `client-key create`: 32 bytes aleatorios en base64url. */
export const CLIENT_KEY = /^[A-Za-z0-9_-]{43}$/
export const hashClientKey = (key: string): Buffer => createHash('sha256').update(key, 'utf8').digest()
/** Un teléfono internacional (E.164): `+`, el prefijo del país y el número, de 7 a 15 cifras en total. */
const PHONE = /^\+[1-9][0-9]{6,14}$/
/** Una referencia de conexión: texto visible sin espacios. Para Muse, `muse:<32 hex>`. */
const CONTACT_ADDRESS = /^[\x21-\x7e]{1,200}$/
const QUERY_NAME = /^[a-z][a-z0-9_]{0,63}$/
const ARGUMENT_NAME = /^[a-z][a-z0-9_]{0,39}$/
const NOT_IDENTIFIED: ClientAnswer = Object.freeze({ identified: false })

/**
 * Un teléfono tal como lo apuntó el negocio, en forma internacional (`+447700900123`), o `null` si no lo es. Quita
 * espacios, puntos, guiones y paréntesis, y admite `00` en lugar de `+`. Un número sin prefijo internacional no es
 * internacional: no se adivina el país.
 */
export function normalizePhone(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length > 40) return null
  const compact = value.replace(/[\s().-]/g, '')
  const international = compact.startsWith('00') ? `+${compact.slice(2)}` : compact
  return PHONE.test(international) ? international : null
}

/**
 * Quién pregunta, según las cabeceras del conector. La única función que lo decide. Solo cuentan dos verificaciones,
 * `app_connection` y `phone`; con cualquier otra, o sin ninguna, no hay nadie (`{}`), aunque lleguen las demás cabeceras.
 *
 * - **La conexión** (`connection`), con cualquiera de las dos: `Contact-Address` es la referencia opaca y estable de la
 *   conexión. Reconoce a la conexión que vuelve, no al cliente.
 * - **El cliente** (`customer`), solo con `phone` y un `Contact-Phone` internacional válido: el cliente del negocio con
 *   ese teléfono. La comparación es del número entero, con su prefijo, contra lo que apuntó el negocio, y tiene que
 *   haber exactamente un cliente. Cero, varios, o un teléfono guardado sin prefijo internacional: ningún cliente.
 *
 * Las dos van por separado: quien demuestra su teléfono sigue siendo la misma conexión, aunque su número no esté en la
 * ficha. Sin `candidates` (el módulo no lo declara, o la consulta no es de cliente), no se busca el cliente. A
 * `candidates` solo le llegan las seis últimas cifras.
 */
export async function identifyClient(headers: Headers, candidates?: (lastDigits: string) => Promise<readonly CustomerCandidate[]>): Promise<ClientIdentity> {
  const verification = headers.get('contact-verification')
  if (verification !== 'app_connection' && verification !== 'phone') return {}
  const identity: ClientIdentity = {}
  const address = headers.get('contact-address') ?? ''
  if (CONTACT_ADDRESS.test(address)) identity.connection = address
  if (verification === 'phone') {
    const phone = headers.get('contact-phone') ?? ''
    if (PHONE.test(phone) && candidates) {
      const matches = new Set<string>()
      for (const candidate of await candidates(phone.slice(-6))) {
        // Una referencia que no lo es es un error del módulo: mejor un 503 que contar mal las coincidencias.
        if (!candidate || typeof candidate.ref !== 'string' || !candidate.ref || candidate.ref.length > 200) throw new ClientDoorError('customerCandidates: cada candidato lleva una referencia de 1 a 200 caracteres')
        if (normalizePhone(candidate.phone) === phone) matches.add(candidate.ref)
      }
      if (matches.size === 1) identity.customer = [...matches][0]
    }
  }
  return identity
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= max

/** Comprueba lo que declara el módulo. Si algo no cumple, el módulo no arranca. */
export function checkClientDoor(door: ClientDoor, schema: string): void {
  const fail = (message: string) => { throw new ClientDoorError(`Entrada de clientes: ${message}`) }
  if (!isRecord(door) || !Array.isArray(door.queries)) fail('`queries` es una lista de consultas')
  if (door.queries.length > MAX_CLIENT_QUERIES) fail(`como mucho ${MAX_CLIENT_QUERIES} consultas`)
  const names = new Set<string>()
  for (const query of door.queries) {
    const name = isRecord(query) && typeof query.name === 'string' ? query.name : ''
    const where = `consulta ${JSON.stringify(name)}`
    if (!QUERY_NAME.test(name) || !name.startsWith(`${schema}_`) || name.length === schema.length + 1) fail(`${where}: el nombre empieza por el esquema del módulo y un guion bajo (${schema}_…), en minúsculas, cifras y _ (64 como mucho)`)
    if (names.has(name)) fail(`${where}: nombre repetido`)
    names.add(name)
    if (!CLIENT_AUDIENCES.includes(query.audience)) fail(`${where}: «audience» es anyone, connection o customer`)
    if (!text(query.description, 1000)) fail(`${where}: falta la descripción (1000 caracteres como mucho)`)
    if (typeof query.run !== 'function') fail(`${where}: falta «run»`)
    const properties = query.properties ?? {}
    if (!isRecord(properties) || Object.keys(properties).length > 16) fail(`${where}: «properties» es un objeto de hasta 16 argumentos`)
    for (const [argument, spec] of Object.entries(properties)) {
      if (!ARGUMENT_NAME.test(argument)) fail(`${where}: argumento ${JSON.stringify(argument)} en minúsculas, cifras y _`)
      const maxLength = isRecord(spec) ? spec.maxLength : undefined
      if (!isRecord(spec) || spec.type !== 'string' || !text(spec.description, 300) || (maxLength !== undefined && (!Number.isInteger(maxLength) || (maxLength as number) < 1 || (maxLength as number) > 1000))) {
        fail(`${where}: el argumento ${argument} es {type: 'string', description, maxLength?} con maxLength de 1 a 1000`)
      }
    }
    const required = query.required ?? []
    if (!Array.isArray(required) || new Set(required).size !== required.length || required.some(item => !Object.hasOwn(properties, item))) fail(`${where}: «required» nombra argumentos declarados, sin repetir`)
    if (query.audience === 'customer' && typeof door.customerCandidates !== 'function') fail(`${where}: una consulta de cliente necesita «customerCandidates»`)
  }
}

export interface ClientDoorOptions {
  /** El esquema del módulo (`module.json`): los nombres de las consultas empiezan por él. */
  schema: string
  /** El pool del rol de ejecución, con `search_path` en el esquema del módulo (`modulePool`). */
  database: () => Pick<pg.Pool, 'query' | 'connect'>
}

/** El handler de `POST /mcp`. Un fallo de la base o de una consulta sube tal cual: el servidor lo contesta como 503, sin detalles. */
export function createClientDoor(door: ClientDoor, options: ClientDoorOptions): Handler {
  checkClientDoor(door, options.schema)
  const queries = new Map(door.queries.map(query => [query.name, query]))
  const tools = door.queries.map(query => ({
    name: query.name,
    description: query.description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(query.properties ?? {}).map(([name, spec]) => [name, { type: 'string', description: spec.description, maxLength: spec.maxLength ?? 200 }])),
      ...(query.required?.length ? { required: [...query.required] } : {}),
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  }))
  return async request => {
    // 1. La clave. Hasta aquí no se ha leído nada más de la petición.
    const key = readBearer(request.headers.get('authorization')) ?? ''
    if (!CLIENT_KEY.test(key)) return unauthorized()
    const pool = options.database()
    const found = await pool.query<{ tenant_id: string; company_id: string; verifies_phone: boolean }>('SELECT tenant_id, company_id, verifies_phone FROM base_client_keys WHERE key_hash = $1', [hashClientKey(key)])
    if (!found.rows[0]) return unauthorized()
    const scope: Scope = { tenantId: found.rows[0].tenant_id, companyId: found.rows[0].company_id }
    // Quien llama afirma más de lo que puede su clave. Se dice, en vez de contestar «no identificado»: es un error al
    // configurar el conector, y callado parecería que el negocio no conoce a nadie.
    if (request.headers.get('contact-verification') === 'phone' && found.rows[0].verifies_phone !== true) {
      return jsonError(403, 'phone_not_allowed', 'Esta clave no puede afirmar que un teléfono está verificado.')
    }

    // 2. El mensaje JSON-RPC.
    let message: unknown
    try { message = JSON.parse(await request.text()) } catch { return rpcError(null, -32700, 'parse error', 400) }
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(null, -32600, 'invalid request', 400)
    const { id, method, params } = message
    if (id === undefined) return new Response(null, { status: 202 }) // un aviso no lleva respuesta
    if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'invalid request', 400)
    if (method === 'tools/list') return json({ jsonrpc: '2.0', id, result: { tools } })
    if (method !== 'tools/call') return rpcError(id, -32601, 'method not found')
    const query = isRecord(params) && typeof params.name === 'string' ? queries.get(params.name) : undefined
    if (!query) return rpcError(id, -32602, 'unknown tool')
    const args = readArguments(query, isRecord(params) ? params.arguments : undefined)
    if (typeof args === 'string') return rpcError(id, -32602, args)

    // 3. Quién pregunta, solo si la consulta lo necesita, y la consulta, en solo lectura. Cada una recibe solo lo suyo:
    //    `connection`, la referencia de la conexión; `customer`, la del cliente; nunca las dos.
    const answer = await readOnly(pool, async db => {
      if (query.audience === 'anyone') return query.run({ db, scope, args })
      const candidates = query.audience === 'customer' && door.customerCandidates
        ? (lastDigits: string) => door.customerCandidates!({ db, scope, lastDigits })
        : undefined
      const { connection, customer } = await identifyClient(request.headers, candidates)
      if (query.audience === 'connection') return connection ? query.run({ db, scope, args, connection }) : NOT_IDENTIFIED
      return customer ? query.run({ db, scope, args, customer }) : NOT_IDENTIFIED
    })
    if (!isRecord(answer)) throw new ClientDoorError(`La consulta ${query.name} no devolvió un objeto`)
    const body = { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer, isError: false } }
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_ANSWER_BYTES) return rpcError(id, -32603, 'answer too large')
    return json(body)
  }
}

const unauthorized = () => jsonError(401, 'unauthorized', 'Hace falta una clave válida de la entrada de clientes.', {}, { 'WWW-Authenticate': 'Bearer' })
const rpcError = (id: string | number | null, code: number, message: string, status = 200) => json({ jsonrpc: '2.0', id, error: { code, message } }, status)

/** Los argumentos tal como los declara la consulta: solo los suyos, de texto y dentro de su tamaño, y los obligatorios. */
function readArguments(query: ClientQuery, raw: unknown): Record<string, string> | string {
  const input = raw ?? {}
  if (!isRecord(input)) return 'invalid arguments'
  const properties = query.properties ?? {}
  const args: Record<string, string> = {}
  for (const [name, value] of Object.entries(input)) {
    const spec = Object.hasOwn(properties, name) ? properties[name] : undefined
    if (!spec) return `unknown argument ${name.slice(0, 40)}`
    if (typeof value !== 'string' || [...value].length > (spec.maxLength ?? 200)) return `invalid argument ${name}`
    args[name] = value
  }
  for (const name of query.required ?? []) if (!args[name]?.trim()) return `missing argument ${name}`
  return args
}

/** Una transacción de solo lectura con una conexión del pool: la consulta no puede escribir aunque lo intente. */
async function readOnly<T>(pool: Pick<pg.Pool, 'connect'>, work: (db: ClientDatabase) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let failure: Error | undefined
  try {
    await client.query('BEGIN READ ONLY')
    const value = await work(client)
    await client.query('COMMIT')
    return value
  } catch (error) {
    failure = error instanceof Error ? error : new Error('La consulta falló')
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    // Tras un fallo, la conexión se descarta en vez de volver al pool.
    client.release(failure)
  }
}
