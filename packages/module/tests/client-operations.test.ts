/**
 * Nueva: qué vale como un «sí» a las condiciones (`isAcceptance`), sin base de datos. Lo demás de preparar y confirmar está
 * en `tests-db/client-operations.test.ts`, contra PostgreSQL de verdad.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAcceptance } from '../src/client-operations'

test('vale un «yes» con alguna letra o algún emoji en las palabras del cliente', () => {
  for (const words of ['sí', 'SÍ', 'ok', '👍', '👍🏽', '✅', 'a las 11', 'da', 'да', 'はい', 'نعم', 'sí, a las 10h', '10h ok', '10 h 30 👍', 'h', 'oh 3', '❤️', '👨‍👩‍👧', '10hrs ok', '10 horas', '10hrx', 'diez', '10 am', 'nº 3', '🕙 ok', 's\u200bí']) assert.equal(isAcceptance(words, 'yes'), true, words)
})

test('una cifra suelta no es un «sí», se escriba como se escriba; tampoco lo que no dice nada', () => {
  for (const words of ['3', '10h', '10 H', '10h30', '10  h 30', '10\u00a0h', '«3»', '3️⃣', '1️⃣0️⃣', '3º', '3ª', '10:30', '27/12', '+3', '٣', '¿?', '…', '', ' ', ' \n\t ',
    '10hs', '10 hr', '10 hrs', '10 HRS', '10Hr.', '10h-11h', '10 hrs - 11 hrs', '3º h', '10hº', '🔟', '🕐', '🕙', '🕧', '10 🕙', '10h 🕙', '✓',
    '3\u200b', '10\u200bh', '10h\u200b', '1\u20600 hrs', '\ufeff3', '3\u3164', '\u3164', '\u200d']) assert.equal(isAcceptance(words, 'yes'), false, JSON.stringify(words))
})

test('solo «yes» confirma: con cualquier otra cosa que diga el agente de ellas, ni un «sí» vale', () => {
  for (const wordsAre of ['yes_to_something_else', 'change', 'unclear', '', 'Yes', 'no', 'constructor']) for (const words of ['sí', 'ok', '👍', '3']) assert.equal(isAcceptance(words, wordsAre), false, `${words} ${wordsAre}`)
})
