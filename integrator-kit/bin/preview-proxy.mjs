/**
 * Deja ver el módulo dentro de Devia. El anfitrión de desarrollo y el módulo prohíben que otra página los incruste
 * (`frame-ancestors`), y la vista previa de Devia es justo eso. Este intermediario ocupa sus puertos de siempre, solo en
 * este Mac, y quita esa única regla de las respuestas. El módulo no cambia: en producción la prohibición sigue.
 */
import http from 'node:http'

const ROUTES = [[7160, 7170], [7161, 7171]] // [puerto de siempre, puerto al que se mueve el contenedor]
for (const [port, target] of ROUTES) {
  const server = http.createServer((req, res) => {
    const upstream = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: req.headers }, answer => {
      const headers = { ...answer.headers }
      const policy = headers['content-security-policy']
      if (policy) headers['content-security-policy'] = policy.split(';').filter(rule => !rule.trim().startsWith('frame-ancestors')).join(';')
      res.writeHead(answer.statusCode, headers)
      answer.pipe(res)
    })
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  })
  server.on('error', error => { console.error(`El puerto ${port} está ocupado o no se puede abrir (${error.code}).`); process.exit(1) })
  server.listen(port, '127.0.0.1')
}
