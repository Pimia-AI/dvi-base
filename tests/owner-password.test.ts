import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
/**
 * El servicio que atiende peticiones no lleva la contraseña del rol propietario: con ella, quien consiguiera ejecutar
 * algo en el módulo podría crear claves de la entrada de clientes o cambiar las tablas. Solo la lleva `migrate`.
 */
test('la contraseña del propietario, solo en el servicio migrate', () => {
  for (const file of ['template/compose.yaml', 'template/deploy/compose.server.yaml', 'examples/notes/compose.yaml']) {
    const [shared, services] = readFileSync(file, 'utf8').split(/^services:$/m)
    assert.ok(!shared.includes('DATABASE_OWNER_URL:'), `${file}: no va en lo que comparten los servicios`)
    const named = services.split(/^ {2}(?=[a-z-]+:$)/m).slice(1).map(text => [text.slice(0, text.indexOf(':')), text] as const)
    assert.ok(named.some(([name]) => name === 'module'), file)
    assert.deepEqual(named.filter(([, text]) => text.includes('DATABASE_OWNER_URL:')).map(([name]) => name), ['migrate'], file)
  }
})
