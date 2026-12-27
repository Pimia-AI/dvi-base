/**
 * Regresión: a ancho de móvil, el aviso «guardado» tapaba el «Guardar» de la pantalla del módulo y se quedaba la pulsación.
 * Aquí se mira el marcado, sin navegador; en uno de verdad se comprobó en `docs/evidencias/16-avisos-del-anfitrion`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'main.tsx'), 'utf8')

test('los avisos se anuncian, no se quedan ninguna pulsación y, en pantallas estrechas, van arriba, sobre la cabecera', () => {
  const regions = [...source.matchAll(/<div className="([^"]*)" aria-live="polite">/g)]
  assert.equal(regions.length, 1, 'una sola zona de avisos, que está siempre en la página')
  const classes = regions[0][1].split(' ')
  assert.ok(classes.includes('fixed') && classes.includes('pointer-events-none'))
  assert.doesNotMatch(source, /pointer-events-auto/, 'ni la zona ni cada aviso')
  assert.ok(classes.includes('top-2') && classes.includes('inset-x-14'), 'arriba, y sin llegar a los dos botones de la cabecera')
  const moved = classes.filter(name => /(^|:)(top|bottom|left|right|inset)/.test(name) && !['top-2', 'inset-x-14'].includes(name))
  assert.deepEqual(moved.sort(), ['md:bottom-4', 'md:inset-x-auto', 'md:right-4', 'md:top-auto'], 'abajo, solo en escritorio (md:)')
})
