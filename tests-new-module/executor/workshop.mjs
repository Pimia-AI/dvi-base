/** Un taller de mentira para `executor.test.ts`: la cola de una instalación, sus claves y lo que informa el ejecutor. */
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const state = { keys: [], items: [], reports: [], registries: [], seen: 0 }
let claim = null
const answer = (method, path, body) => {
  if (method === 'GET' && path === '/installation') return [200, { installation: { id: 'i-1', name: 'Servidor de pruebas', vertical_clave: 'notas', entorno_referencia: 'sbx-1' } }]
  if (method === 'GET' && path === '/installation/queue') { state.seen++; return [200, { items: state.items, claim, busy: null }] }
  if (path === '/installation/registry-credentials') { state.registries.push(body); return [201, {}] }
  if (path === '/installation/claims') { claim = { id: randomUUID(), entrega_id: body.entrega_id, expires_at: new Date(Date.now() + 600_000).toISOString() }; return [201, { claim, item: state.items[0] }] }
  if (path.endsWith('/renewal')) return [200, { claim }]
  if (path.endsWith('/intention')) {
    const execution = { id: randomUUID(), estado: 'pendiente', clave_idempotente: body.clave_idempotente }
    state.items[0] = { ...state.items[0], estado: 'en_curso', ejecucion: execution }
    return [201, { ejecucion_id: execution.id, estado: 'pendiente' }]
  }
  if (path.endsWith('/report')) { state.reports.push(body); state.items = []; claim = null; return [201, { report: { ...body, applied: true } }] }
  return [404, { error: 'no_encontrado' }]
}
createServer(async (request, response) => {
  let text = ''; for await (const chunk of request) text += chunk
  const body = text ? JSON.parse(text) : {}, path = request.url
  const send = ([status, value]) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  if (path === '/test') { Object.assign(state, body); return send([200, state]) }
  if (!state.keys.includes(request.headers.authorization?.replace('Bearer ', ''))) return send([401, { error: 'sin_credencial' }])
  send(answer(request.method, path.replace('/v1', ''), body))
}).listen(7999, '127.0.0.1')
