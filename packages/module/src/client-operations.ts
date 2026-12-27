import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import { ClientDoorError } from './client-door-error'
import type { ClientAnswer, ClientDatabase, ClientQueryArgument } from './client-door'
import { hasTransactionControl } from './migrations'
import type { Scope } from './store'
/**
 * Preparar y confirmar: cómo cambia algo en el módulo el **cliente** del negocio, hablando con un agente. El módulo
 * declara cada operación una vez, con una sola función (`run`) que la hace y devuelve sus condiciones; la base la
 * convierte en dos herramientas, `<esquema>_prepare_<nombre>` y `<esquema>_confirm_<nombre>`, más
 * `<esquema>_get_pending_proposal` para todas. Boksia también prepara y confirma, con los mismos nombres, pero allí no se
 * piden las palabras del cliente ni existe `not_accepted`, y la propuesta no dura solo un turno.
 *
 * - **Preparar no cambia nada.** La base ejecuta `run` de verdad en una transacción, se queda con las condiciones y la
 *   deshace: así son las exactas, con todas las reglas del módulo. Guarda la propuesta para el turno siguiente.
 * - **Confirmar pide las palabras del cliente y qué son.** Recibe `proposal_id`, `customer_words` y `words_are`. Si no son
 *   un «sí» (`isAcceptance`), contesta `not_accepted` y borra la propuesta. Las palabras no se guardan ni se apuntan.
 * - **Confirmar hace lo que se enseñó o no hace nada.** Repite `run` con los argumentos guardados y, si las condiciones ya
 *   no son las mismas, deshace y contesta `terms_changed`. El resultado se guarda en la misma transacción que la
 *   operación: repetir la confirmación da el mismo resultado durante un día, sin repetirla.
 * - **El cliente tiene que haber podido contestar.** No se confirma en el turno que preparó, y en un turno solo se
 *   prepara una cosa. Lo que preparó un intento del turno que no llegó al cliente se retira.
 * - **Y contesta en el turno siguiente.** El primero distinto del que preparó es el de la respuesta. En cualquier otro
 *   posterior, la propuesta sin confirmar se borra al empezar: un «sí» no cae en lo que se enseñó hace dos mensajes. Las
 *   2 horas son el máximo dentro de ese turno.
 * - **Una propuesta viva por cliente y conversación.** Preparar otra retira la anterior, también si se rechaza.
 * - **Quién.** Solo un teléfono verificado, con una clave que pueda afirmarlo. Aquí el módulo sí recibe el número
 *   entero: lo necesita para apuntarlo, y viene del canal, nunca de un argumento.
 *
 * *Límite:* las palabras del cliente las copia el agente, y qué son lo dice él. La base solo rechaza lo que no puede ser un
 * «sí»: baja mucho el fallo, pero no garantiza que el cliente dijera que sí.
 *
 * Quien llama pone el turno en las cabeceras, nunca el modelo: `Conversation-Id` y `Turn-Id` (obligatorias),
 * `Turn-Attempt` y `Context-Since`. A quien no las manda, como el conector de Muse, no se le ofrecen las operaciones.
 */
export interface OperationContext {
  /** La transacción de la operación, con el rol de ejecución. No puede abrirla, cerrarla ni partirla. */
  db: ClientDatabase
  scope: Scope
  args: Readonly<Record<string, string>>
  /** El teléfono verificado de quien escribe, en forma internacional (`+447700900123`). */
  phone: string
  /** La referencia del cliente con ese teléfono (`customerCandidates`), o `null` si el negocio no tiene ninguno. */
  customer: string | null
}
export interface OperationOutcome {
  /** Las condiciones, en texto y completas: es lo que el agente enseña y lo que el cliente acepta. Sin nada que cambie solo (un id, la hora de ahora). */
  terms: string
  /** Los mismos datos por separado, si le sirven al agente. */
  termsData?: Record<string, unknown>
  /** Cómo ha quedado, para contárselo al cliente. Solo sale al confirmar. */
  result: ClientAnswer
}
export interface ClientOperation {
  /** Qué es, en minúsculas, cifras y _: `booking` da `<esquema>_prepare_booking` y `<esquema>_confirm_booking`. */
  name: string
  /** Lo lee el agente, en inglés: qué prepara y de dónde salen los argumentos. Las reglas de los dos pasos las añade la base detrás, y por eso su tope es `MAX_OPERATION_DESCRIPTION`. */
  description: string
  properties?: Readonly<Record<string, ClientQueryArgument>>
  required?: readonly string[]
  /** Si quita o sustituye algo que ya existía (cancelar, cambiar). */
  destructive?: boolean
  /**
   * Hace la operación. Se ejecuta dos veces, al preparar (y se deshace) y al confirmar, así que no puede tener efectos
   * fuera de `db`. Si no se puede hacer, lanza `OperationRefused`; cualquier otro error es un fallo del módulo.
   */
  run(context: OperationContext): Promise<OperationOutcome>
}
/** La operación no se puede hacer, y el agente tiene que saber por qué: un código estable y una frase, en inglés, con qué hacer. */
export class OperationRefused extends Error {
  constructor(readonly code: string, message: string, readonly details: Readonly<Record<string, unknown>> = {}) { super(message) }
}

export const PROPOSAL_TTL_MS = 2 * 60 * 60 * 1000
export const RESULT_TTL_MS = 24 * 60 * 60 * 1000
/** Lo que devuelve una operación, contado antes de guardarla: una respuesta que no se pudiera entregar no se hace. */
export const MAX_OUTCOME_BYTES = 16 * 1024
const MAX_TERMS = 4000
const OPAQUE = /^[\x21-\x7e]{1,128}$/
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const REFUSAL_CODE = /^[a-z][a-z0-9_]{0,47}$/

/** Quien llama y su turno. `arrived` es cuándo llegó la petición, antes de esperar a nada: es lo que se compara con `since`. */
export interface OperationCaller { scope: Scope; phone: string; conversation: string; turn: string; attempt: number; since: Date; arrived: Date }

/** Un argumento de una herramienta de la base. Además de lo que declara un módulo, puede admitir solo unos valores, o llegar en blanco aunque sea obligatorio. */
export interface ToolArgument extends ClientQueryArgument { values?: readonly string[]; blank?: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * Lo que pueden ser las palabras del cliente (`words_are`): qué significa cada valor y la frase con la que se rechaza. De
 * aquí salen los valores que se admiten, su descripción y el rechazo: añadir uno es añadir una línea. Solo `yes` confirma,
 * y su frase es para cuando en las palabras no hay ninguna letra ni ningún emoji.
 */
const WORDS_ARE: Readonly<Record<string, { means: string; refusal: string }>> = {
  yes: { means: 'they accept these terms, which your last message showed them and asked them to confirm', refusal: 'Nothing was done and the proposal is gone: a number on its own is not a yes to the terms. Prepare again now with what they want, show them the terms and ask whether they confirm them.' },
  yes_to_something_else: { means: 'your last message did not do that, so they accept another thing you asked or offered', refusal: 'Nothing was done and the proposal is gone: they have not accepted these terms. If someone from the business has said that this is not possible, offer what is possible. Otherwise prepare again now, show them the terms and ask whether they confirm them.' },
  change: { means: 'they give another time, date, name or quantity, in figures or in words', refusal: 'Nothing was done and the proposal is gone. Prepare again now with what they want, show them the new terms and ask whether they confirm them.' },
  unclear: { means: 'anything else', refusal: 'Nothing was done and the proposal is gone: that is not a clear yes. Prepare the same again now, show them the terms and ask whether they confirm them.' },
}
const ACCEPTANCE: Readonly<Record<'customer_words' | 'words_are', ToolArgument>> = {
  // En blanco también llega a `confirm`: es un «no es un sí», no una llamada mal hecha.
  customer_words: { type: 'string', maxLength: 500, blank: true, description: "The customer's own words that say yes to the terms you showed them, copied letter for letter: their message, or the part of it that says yes. If nothing in it says yes, do not call this tool." },
  words_are: { type: 'string', values: Object.keys(WORDS_ARE), description: `What those words are. ${Object.entries(WORDS_ARE).map(([value, { means }]) => `"${value}": ${means}.`).join(' ')}` },
}
/**
 * Si unas palabras valen como aceptación: el agente dice que son un `yes` y, quitando lo que solo acompaña a una cifra, queda
 * alguna letra o algún emoji. Con un `yes`, «sí», «да», «👍» o «a las 11» valen; «3», «10h30», «10 hrs», «3º», «3️⃣» o «🔟», no.
 * Solo mira lo que recibe: no sabe si las palabras son de verdad del cliente.
 */
export function isAcceptance(words: string, wordsAre: string): boolean {
  const rest = words
    // Lo que no se ve: puede ir entre una cifra y su «h», y alguno es una letra para Unicode.
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    // `º` y `ª` son letras para Unicode; 🔟 y los relojes (🕐 a 🕧), emojis que dicen una cifra. «3️⃣» no hace falta: es `Emoji`, pero no `Extended_Pictographic`.
    .replace(/[ºª\u{1F51F}\u{1F550}-\u{1F567}]/gu, '')
    // Las horas: «10h», «10 hr», «10hs», «10 hrs», si no empieza ahí una palabra («10 horas»).
    .replace(/(\p{Nd})\s*h(?:rs?|s)?(?!\p{L})/giu, '$1')
  return wordsAre === 'yes' && /[\p{L}\p{Extended_Pictographic}]/u.test(rest)
}

/** El turno, de las cabeceras. Con una que falta o no se puede leer, el rechazo: nunca se ignora. */
export function readCaller(headers: Headers, scope: Scope, phone: string, arrived: Date): OperationCaller | OperationRefused {
  const invalid = (field: string, code: 'required' | 'invalid') =>
    new OperationRefused('validation_failed', `The ${field} header is ${code === 'required' ? 'missing' : 'not valid'}, so nothing was done. This is a fault of the platform, not of the customer.`, { fields: [{ field, code }] })
  const conversation = headers.get('conversation-id') ?? '', turn = headers.get('turn-id') ?? ''
  for (const [field, value] of [['Conversation-Id', conversation], ['Turn-Id', turn]] as const) {
    if (!value) return invalid(field, 'required')
    if (!OPAQUE.test(value)) return invalid(field, 'invalid')
  }
  const rawAttempt = headers.get('turn-attempt'), rawSince = headers.get('context-since')
  if (rawAttempt !== null && !/^[1-9][0-9]{0,8}$/.test(rawAttempt)) return invalid('Turn-Attempt', 'invalid')
  const since = rawSince === null ? new Date(0) : new Date(RFC3339.test(rawSince) ? rawSince : NaN)
  if (Number.isNaN(since.getTime())) return invalid('Context-Since', 'invalid')
  return { scope, phone, conversation, turn, attempt: rawAttempt === null ? 1 : Number(rawAttempt), since, arrived }
}

interface ProposalRow { id: string; kind: string; args: Record<string, string>; terms: string; terms_data: Record<string, unknown> | null; turn_id: string; expires_at: Date }
type Settled = { answer: ClientAnswer } | { refusal: OperationRefused }

const PREPARES = ' It changes and reserves nothing: it checks the request and answers with its exact `terms` and a `proposal_id` valid for the next turn only: after that, prepare again. Show the customer the whole `terms`, translated only if they are not in their language, ask whether they confirm them, and end your turn. Prepare only one thing per turn. Preparing anything drops the earlier proposal, even when it is refused.'
/** Los motores de los agentes cortan ahí la descripción de cada herramienta. */
export const MAX_TOOL_DESCRIPTION = 1024
/** Lo que le queda al módulo para describir una operación: con más, se cortarían las reglas de los dos pasos, que van al final. */
export const MAX_OPERATION_DESCRIPTION = MAX_TOOL_DESCRIPTION - PREPARES.length
const CONFIRMS = ' Call it only when the customer, in a message after seeing the terms, has clearly accepted them; «yes, but…» is not a yes: prepare again. It is done only if the answer has `done: true`. Calling it again with the same `proposal_id` never does it twice.'
/** Va con las condiciones, al prepararlas y al volver a mirarlas en ese turno: es lo último que lee el agente antes de contestar al cliente. */
const NEXT = 'Nothing is done yet. If someone from the business has already told the customer that this is not possible, do not show it or ask them to confirm it: tell them so, offer what is possible and end your turn. Otherwise show the customer these terms, whole and translated into the language they write in, ask whether they confirm them and end your turn.'
/** Lo mismo, al mirarlas cuando el cliente ya ha contestado: qué hacer según lo que haya dicho. */
const NEXT_ONCE_ANSWERED = 'Nothing is done yet, and this proposal can only be confirmed now, in this turn. If someone from the business has already told the customer that this is not possible, do not confirm it or prepare it again: tell them so, offer what is possible and end your turn. Otherwise it depends on their last message. A clear yes, however short and in any language, when your last message asked them to confirm this: confirm it now, without preparing again, and answer anything else they ask. A yes when your last message asked or offered something else: they have not accepted this, so prepare again. They do not want it, or not yet: do nothing. A number, a time, a date, a name or any other detail, in figures or in words: it is a change, so prepare again with it. A question and no yes: prepare the same again, so that they can say yes to it, and answer them. After preparing, show the new terms, whole and in their language, ask whether they confirm them and end your turn.'
const GONE = ' Any earlier proposal in this conversation is no longer pending.'

const notFound = () => new OperationRefused('proposal_not_found', 'There is no such proposal pending in this conversation, so nothing was done now. It may have been done before: look at what the customer has before preparing it again, and ask for a new yes.')
/**
 * El mismo código cuando sí hay una propuesta viva: puede ser su identificador mal copiado, y volver a prepararla
 * obligaría al cliente a decir que sí otra vez. No lleva el identificador bueno, para que el agente mire antes qué confirma.
 */
const notThePending = (schema: string) => new OperationRefused('proposal_not_found', `That proposal_id is not the one of the proposal pending in this conversation, or this is not the tool that confirms it, so nothing was done now. Call ${pendingToolName(schema)} and look at its terms. If they are the ones the customer has just accepted, copy its whole proposal_id and confirm it in this same turn. If they are not, show them to the customer, ask whether they confirm them and end your turn.`)

export const toolNames = (schema: string, name: string) => ({ prepare: `${schema}_prepare_${name}`, confirm: `${schema}_confirm_${name}` })
export const pendingToolName = (schema: string) => `${schema}_get_pending_proposal`

/** Las operaciones de un módulo, ya comprobadas (`checkClientDoor`): sus herramientas y cómo se ejecutan. */
export function createOperations(operations: readonly ClientOperation[], schema: string, findCustomers: (db: ClientDatabase, caller: OperationCaller) => Promise<ReadonlySet<string>>) {
  const hints = (readOnly: boolean, destructive = false) => ({ readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: true, openWorldHint: false })
  const confirmation: Readonly<Record<string, ToolArgument>> = { proposal_id: { type: 'string', description: `The proposal_id of the matching prepare tool or of ${pendingToolName(schema)}.`, maxLength: 64 }, ...ACCEPTANCE }
  const tools: { name: string; description: string; properties: Readonly<Record<string, ToolArgument>>; required: readonly string[]; annotations: ReturnType<typeof hints> }[] = [
    {
      name: pendingToolName(schema), properties: {}, required: [], annotations: hints(true),
      description: 'What this conversation has prepared and not confirmed (`pending`: proposal_id, kind, terms, expires_at) and the last thing it confirmed in the past day (`last_result`, as it was then); null when there is none. Call it when the customer answers a question about terms, and whenever you do not know whether something was done.',
    },
    ...operations.flatMap(operation => {
      const names = toolNames(schema, operation.name)
      return [
        { name: names.prepare, description: operation.description + PREPARES, properties: operation.properties ?? {}, required: operation.required ?? [], annotations: hints(true) },
        { name: names.confirm, description: `Does what ${names.prepare} prepared.${CONFIRMS}`, properties: confirmation, required: Object.keys(confirmation), annotations: hints(false, operation.destructive === true) },
      ]
    }),
  ]
  const steps = new Map<string, { operation: ClientOperation; confirm: boolean }>(operations.flatMap(operation => {
    const names = toolNames(schema, operation.name)
    return [[names.prepare, { operation, confirm: false }], [names.confirm, { operation, confirm: true }]] as const
  }))

  /** Las operaciones de un cliente en una empresa van de una en una, aunque hable por dos conversaciones a la vez. */
  const lock = (db: ClientDatabase, { scope, phone }: OperationCaller) =>
    db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['dvi-base:client', schema, scope.tenantId, scope.companyId, phone])])
  /** De quién es una propuesta: del teléfono en esa conversación. En la base solo queda su huella. */
  const owner = ({ scope, phone, conversation }: OperationCaller) =>
    [scope.tenantId, scope.companyId, createHash('sha256').update(JSON.stringify([phone, conversation]), 'utf8').digest()]
  /**
   * Lo que toca al empezar un turno, con el cerrojo ya cogido. Se retira lo que preparó un intento anterior de este turno,
   * porque su respuesta no llegó al cliente (en el turno siguiente ya no se sabría), y lo que ya tuvo su turno de respuesta.
   * En lo que no lo ha tenido, se apunta que es este. Va en cada petición: después de la primera, no encuentra nada que hacer.
   */
  async function start(db: ClientDatabase, caller: OperationCaller): Promise<void> {
    await db.query(
      `DELETE FROM base_client_proposals WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND confirmed_at IS NULL
       AND ((turn_id = $4 AND turn_attempt < $5) OR (turn_id <> $4 AND answer_turn_id <> $4))`, [...owner(caller), caller.turn, caller.attempt])
    await db.query(
      `UPDATE base_client_proposals SET answer_turn_id = $4 WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND confirmed_at IS NULL
       AND turn_id <> $4 AND answer_turn_id IS NULL`, [...owner(caller), caller.turn])
  }
  const startTurn = async (pool: Pick<pg.Pool, 'connect'>, caller: OperationCaller): Promise<void> => {
    await settle(pool, async db => { await lock(db, caller); await start(db, caller); return { answer: {} } })
  }

  async function run(db: ClientDatabase, operation: ClientOperation, caller: OperationCaller, args: Readonly<Record<string, string>>): Promise<OperationOutcome> {
    const customers = await findCustomers(db, caller)
    // Con dos fichas no se sabe cuál es: apuntarlo en una, o abrir otra, sería adivinar.
    if (customers.size > 1) throw new OperationRefused('customer_ambiguous', 'The business has more than one record under this phone number, so nothing can be done from here: tell the customer to contact the business.')
    const outcome = await operation.run({ db: withoutTransactionControl(db), scope: caller.scope, args, phone: caller.phone, customer: [...customers][0] ?? null })
    checkOutcome(operation, outcome)
    return outcome
  }

  async function prepare(db: ClientDatabase, operation: ClientOperation, caller: OperationCaller, args: Readonly<Record<string, string>>): Promise<Settled> {
    const { rows: [earlier] } = await db.query<ProposalRow & { confirmed: boolean }>(
      `SELECT id, kind, args, terms, terms_data, turn_id, expires_at, confirmed_at IS NOT NULL AS confirmed FROM base_client_proposals
       WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND turn_id = $4 AND prepared_at >= $5 AND expires_at > $6 ORDER BY confirmed LIMIT 1`,
      [...owner(caller), caller.turn, caller.since, caller.arrived])
    if (earlier) {
      // La misma llamada repetida (se perdió la respuesta): la misma propuesta, con su plazo.
      if (!earlier.confirmed && earlier.kind === operation.name && canonical(earlier.args) === canonical(args)) return { answer: shown(earlier) }
      return { refusal: new OperationRefused('proposal_same_turn', `Something was already prepared in this turn, so this was not looked at and the earlier proposal is unchanged. Show the customer the terms of the earlier one (${pendingToolName(schema)} gives them), end your turn and wait for their answer. Leave this for after they answer, and tell them so.`) }
    }
    let outcome: OperationOutcome | undefined, refusal: OperationRefused | undefined
    await db.query('SAVEPOINT work')
    try { outcome = await run(db, operation, caller, args) } catch (error) {
      if (!(error instanceof OperationRefused)) throw error
      refusal = checkRefusal(operation, error)
    }
    await db.query('ROLLBACK TO SAVEPOINT work')
    await db.query('DELETE FROM base_client_proposals WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND confirmed_at IS NULL', owner(caller))
    if (!outcome) return { refusal: new OperationRefused(refusal!.code, refusal!.message + GONE, refusal!.details) }
    const { rows: [saved] } = await db.query<ProposalRow>(
      `INSERT INTO base_client_proposals(tenant_id, company_id, owner_hash, id, kind, args, terms, terms_data, turn_id, turn_attempt, prepared_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id, kind, args, terms, terms_data, turn_id, expires_at`,
      [...owner(caller), `prp_${randomBytes(12).toString('hex')}`, operation.name, JSON.stringify(args), outcome.terms, outcome.termsData ? JSON.stringify(outcome.termsData) : null,
        caller.turn, caller.attempt, caller.arrived, new Date(caller.arrived.getTime() + PROPOSAL_TTL_MS)])
    return { answer: shown(saved) }
  }

  /** Si hay una propuesta viva: la misma que enseñaría `pending`, con el mismo dueño, `Context-Since` y plazo. */
  async function hasPending(db: ClientDatabase, caller: OperationCaller): Promise<boolean> {
    const { rows } = await db.query(
      `SELECT 1 FROM base_client_proposals
       WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND confirmed_at IS NULL AND prepared_at >= $4 AND expires_at > $5`,
      [...owner(caller), caller.since, caller.arrived])
    return rows.length > 0
  }

  async function confirm(db: ClientDatabase, operation: ClientOperation, caller: OperationCaller, { proposal_id: id, customer_words: words, words_are: wordsAre }: Readonly<Record<string, string>>): Promise<Settled> {
    const { rows: [found] } = await db.query<ProposalRow & { result: ClientAnswer | null }>(
      `SELECT id, kind, args, terms, terms_data, turn_id, expires_at, result FROM base_client_proposals
       WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND id = $4 AND kind = $5 AND coalesce(confirmed_at, prepared_at) >= $6`,
      [...owner(caller), id, operation.name, caller.since])
    const expired = found && found.expires_at <= caller.arrived
    // Ya hecha: lo guardado, sin mirar las palabras. Repetir una confirmación no puede depender de cómo se copien.
    if (found?.result && !expired) return { answer: found.result }
    if (found && !found.result && found.turn_id === caller.turn) return { refusal: new OperationRefused('confirmation_same_turn', 'The customer has not answered yet and nothing was done: show them the terms, end your turn and wait for their next message.') }
    if (!isAcceptance(words, wordsAre)) {
      // Se retira la que haya viva, aunque el identificador esté mal copiado: lo que ha dicho el cliente no es un «sí» a
      // ella. Una preparada en este turno no la ha visto todavía, y se queda.
      await db.query('DELETE FROM base_client_proposals WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND confirmed_at IS NULL AND turn_id <> $4', [...owner(caller), caller.turn])
      return { refusal: new OperationRefused('not_accepted', WORDS_ARE[wordsAre].refusal) }
    }
    // Se mira con el cerrojo de `call` ya cogido: entre las dos consultas nadie prepara ni confirma por este cliente.
    if (!found || found.result) return { refusal: await hasPending(db, caller) ? notThePending(schema) : notFound() }
    if (expired) return { refusal: new OperationRefused('proposal_expired', 'The proposal expired and nothing was done: prepare it again, show the terms and ask for a new yes.') }
    // Rechazada, no guarda nada de la operación y la propuesta sigue como estaba: se puede volver a intentar en este turno.
    const undo = async (refusal: OperationRefused): Promise<Settled> => { await db.query('ROLLBACK TO SAVEPOINT work'); return { refusal } }
    await db.query('SAVEPOINT work')
    let outcome: OperationOutcome
    try { outcome = await run(db, operation, caller, found.args) } catch (error) {
      if (!(error instanceof OperationRefused)) throw error
      return undo(checkRefusal(operation, error))
    }
    if (outcome.terms !== found.terms) return undo(new OperationRefused('terms_changed', 'The terms changed since the customer accepted them, and nothing was done: prepare it again, show the new terms and ask for a new yes.'))
    const answer: ClientAnswer = { done: true, kind: operation.name, proposal_id: id, result: outcome.result }
    // El resultado, con la operación. Lo que dijo el cliente se vacía: ya no hace falta.
    const { rows: [saved] } = await db.query<{ result: ClientAnswer }>(
      `UPDATE base_client_proposals SET confirmed_at = $5, expires_at = $6, result = $7, args = NULL, terms = NULL, terms_data = NULL
       WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND id = $4 AND confirmed_at IS NULL RETURNING result`,
      [...owner(caller), id, caller.arrived, new Date(caller.arrived.getTime() + RESULT_TTL_MS), JSON.stringify(answer)])
    // Se contesta lo guardado: repetir la confirmación da exactamente la misma respuesta.
    // Sin fila, la limpieza de lo caducado se ha llevado la propuesta entretanto: era la única viva, y ya no hay otra.
    return saved ? { answer: saved.result } : undo(notFound())
  }

  async function pending(db: ClientDatabase, caller: OperationCaller): Promise<Settled> {
    const { rows } = await db.query<ProposalRow & { result: ClientAnswer | null }>(
      `SELECT id, kind, args, terms, terms_data, turn_id, expires_at, result FROM base_client_proposals
       WHERE tenant_id = $1 AND company_id = $2 AND owner_hash = $3 AND coalesce(confirmed_at, prepared_at) >= $4 AND expires_at > $5 ORDER BY confirmed_at DESC NULLS FIRST`,
      [...owner(caller), caller.since, caller.arrived])
    const live = rows.find(row => !row.result)
    return { answer: { pending: live ? shown(live, live.turn_id === caller.turn ? NEXT : NEXT_ONCE_ANSWERED) : null, last_result: rows.find(row => row.result)?.result ?? null } }
  }

  return {
    tools,
    has: (tool: string) => tool === pendingToolName(schema) || steps.has(tool),
    /** Con `tools/list` empieza cada intento de un turno: así cuenta también el que no llega a llamar a nada más. */
    startTurn,
    async call(pool: Pick<pg.Pool, 'connect'>, tool: string, caller: OperationCaller, args: Readonly<Record<string, string>>): Promise<ClientAnswer | OperationRefused> {
      const settled = await settle(pool, async db => {
        await lock(db, caller)
        await start(db, caller)
        const step = steps.get(tool)
        if (!step) return pending(db, caller)
        return step.confirm ? confirm(db, step.operation, caller, args) : prepare(db, step.operation, caller, args)
      }).catch(async error => {
        // El fallo lo ha deshecho todo, también que el turno ha empezado: eso se apunta aparte, porque el turno cuenta igual.
        await startTurn(pool, caller).catch(() => {})
        throw error
      })
      return 'refusal' in settled ? settled.refusal : settled.answer
    },
  }
}

/** Borra lo caducado: propuestas de más de 2 horas y resultados de más de un día, con lo que dijera el cliente. */
export const sweepProposals = (pool: Pick<pg.Pool, 'query'>, now = new Date()) => pool.query('DELETE FROM base_client_proposals WHERE expires_at <= $1', [now])

const shown = (row: ProposalRow, next = NEXT): ClientAnswer =>
  ({ proposal_id: row.id, kind: row.kind, terms: row.terms, ...(row.terms_data ? { terms_data: row.terms_data } : {}), expires_at: row.expires_at.toISOString(), next })
const canonical = (args: Readonly<Record<string, string>>) => JSON.stringify(Object.entries(args).sort(([a], [b]) => (a < b ? -1 : 1)))

function checkOutcome(operation: ClientOperation, outcome: OperationOutcome): void {
  const { terms, termsData, result } = isRecord(outcome) ? outcome as Partial<OperationOutcome> : {}
  if (typeof terms !== 'string' || !terms.trim() || terms.length > MAX_TERMS || !isRecord(result) || (termsData !== undefined && !isRecord(termsData))) {
    throw new ClientDoorError(`La operación ${operation.name} devuelve {terms, termsData?, result}, con las condiciones en un texto de 1 a ${MAX_TERMS} caracteres`)
  }
  if (Buffer.byteLength(JSON.stringify([terms, termsData, result])) > MAX_OUTCOME_BYTES) throw new ClientDoorError(`La operación ${operation.name} devolvió más de ${MAX_OUTCOME_BYTES} bytes`)
}
/** `unavailable` se queda para la base: quien llama lo lee como «no se sabe si se hizo». */
function checkRefusal(operation: ClientOperation, refusal: OperationRefused): OperationRefused {
  if (!REFUSAL_CODE.test(refusal.code) || refusal.code === 'unavailable' || !refusal.message.trim()) throw new ClientDoorError(`La operación ${operation.name} se rechazó sin un código válido y su frase`)
  return refusal
}
/** La transacción es de la base: un `COMMIT` del módulo al preparar dejaría hecho lo que nadie ha aceptado. */
function withoutTransactionControl(db: ClientDatabase): ClientDatabase {
  const query = (...args: unknown[]) => {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || hasTransactionControl(text)) throw new ClientDoorError('Una operación no abre, cierra ni parte su transacción: es de la base')
    return (db as unknown as { query(...args: unknown[]): unknown }).query(...args)
  }
  return { query } as unknown as ClientDatabase
}

/** Una transacción de escritura con una conexión del pool. Un fallo la deshace entera y descarta la conexión. */
async function settle(pool: Pick<pg.Pool, 'connect'>, work: (db: ClientDatabase) => Promise<Settled>): Promise<Settled> {
  const client = await pool.connect()
  let failure: Error | undefined
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const settled = await work(client)
    await client.query('COMMIT')
    return settled
  } catch (error) {
    failure = error instanceof Error ? error : new Error('La operación falló')
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release(failure)
  }
}
