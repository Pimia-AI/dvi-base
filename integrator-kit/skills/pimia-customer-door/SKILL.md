---
name: pimia-customer-door
description: "Úsala cuando pidan que los clientes del negocio pregunten, encarguen, reserven o anulen algo hablando con un agente (WhatsApp, Muse), o cambiar qué se les ofrece por ahí y qué se rechaza: «que no coja reservas los domingos», «tres como mucho». El tono y las palabras del agente van en pimia-agents."
---
# Que los clientes pregunten y pidan cosas hablando

Aquí se programa lo que el agente de atención al cliente **puede hacer**. Cómo contesta es un texto aparte: guía `pimia-agents`. Si esta guía y la copia de la base no dicen lo mismo, manda la copia:
- El contrato: `__KIT__/base-check/docs/entrada-de-clientes.md`. Los tipos: `client-door.ts` y `client-operations.ts`, en `__KIT__/base-check/packages/module/src`.
- Dos operaciones que funcionan, con su carrera: `door`, en `__KIT__/base-check/packages/module/tests-db/client-operations.test.ts`. `examples/notes` no sirve de modelo: solo trae la consulta de estado.

> **Lo que el negocio no puede atender se cierra en los datos del módulo, no con instrucciones al agente:** su horario, sus cierres, sus existencias, sus topes. La app decide y rechaza con un código y una frase que dice qué hacer; el agente solo lo cuenta.

Antes de programar, apunta cada motivo para decir que no, en qué columna está y en qué pantalla lo cambia el negocio. Si falta la columna o la pantalla, es parte del encargo: hazlas antes, con las guías `pimia-module` y `pimia-screens`. «No aceptes domingos» en una `description` no cierra nada. El rol de ejecución no borra filas: un cierre suelto es una fila con su cupo a 0. Uno que se repite (los domingos, agosto) son los días de la semana y los meses cerrados, en una fila por empresa con su pantalla: no generes un día por fila.

Los datos de ejemplo no llegan a producción. Mientras el negocio no haya guardado los suyos no se ofrece nada (cerrado, no abierto), y en el PR va qué tiene que rellenar antes de conectar el canal.

## 1. Elige qué se ofrece y para quién
- Parte de lo que hoy preguntan por teléfono. Suele bastar con dos o tres consultas y una o dos operaciones. Quita la `…_status` de la plantilla.
- Una sola consulta da todo lo que hace falta para pedir: qué hay, qué días, cuánto queda y el precio. No obligues al modelo a encadenar varias.
- El nombre dice qué da (`bakery_catalog`, `bakery_my_orders`). La `description`, en inglés: qué devuelve, cuándo usarla, qué **no** tiene y de qué consulta sale cada argumento. Si dos se pueden confundir, júntalas.
- `anyone`: catálogo, días y precios. `customer`: lo que el negocio tiene de quien pregunta; hoy, solo por un canal con el teléfono verificado (WhatsApp). `connection` hoy casi nunca sirve: ninguna operación recibe la conexión, así que no hay nada apuntado con ella.
- Las operaciones piden siempre el teléfono verificado. Si el encargo dice «por Muse», avisa: por ahí hoy no se ofrecen.

## 2. Qué devuelve una consulta
Lo que no devuelves, el agente no lo sabe: o lo dice o se lo inventa.
```json
{ "today": "2027-01-11", "cakes": [{ "cake": "cheese", "name": "Tarta de queso", "serves": 8, "price_eur": 24 }],
  "days": [{ "day": "2027-01-15", "weekday": "friday", "free": 3 }], "more": false }
```
- Los valores que luego pide la operación (`cake`, `day`), tal cual los espera. Hoy, y el día de la semana de cada fecha: un modelo a veces calcula mal las fechas. La base de datos va en UTC: hoy es `(now() AT TIME ZONE 'Europe/Madrid')::date`, no `current_date`.
- Una consulta no puede rechazar: `OperationRefused` ahí es un fallo sin motivo. Si el argumento no vale (una fecha que no existe), compruébalo antes de ir a la base de datos y dilo en la respuesta (`day_not_valid`).
- Si no hay nada, una lista vacía. Caben unos 30 KB: si la has cortado, `more: true` y un argumento para pedir el resto (un día, una palabra); lo que no sale, el cliente no lo puede pedir. Lo anulado, marcado como anulado. Ni notas internas, ni teléfonos, ni nada de otro cliente.

## 3. La operación
Tablas del ejemplo: `open_days` (una fila por día abierto: cupo y hasta cuándo se admiten encargos), `cakes`, `customers` y `orders`. Va en `operations: [order]` y, en el mismo `clientDoor`, `customerCandidates` (`AGENTS.md` §4), aunque no haya consultas `customer`: sin él, `customer` llega siempre vacío, cada pedido abre otra ficha del mismo teléfono y nada avisa. Los teléfonos se guardan con `normalizePhone`.
```ts
import { randomUUID } from 'node:crypto'
import { OperationRefused, type ClientOperation } from '@dvi-base/module'
export const order: ClientOperation = {
  name: 'order', required: ['cake', 'units', 'day', 'weekday'],
  description: 'Prepares a cake order for this customer. `cake` and `day` come from bakery_catalog. Call it once they have said which cake, how many and which day.',
  properties: {
    cake: { type: 'string', description: 'The `cake` value of bakery_catalog.' },
    units: { type: 'string', description: 'How many cakes, in figures. People are not cakes.', maxLength: 3 },
    day: { type: 'string', description: 'The `day` value of bakery_catalog.', maxLength: 10 },
    weekday: { type: 'string', description: 'The weekday the customer said, in English. If they only gave a date, the `weekday` of that day in bakery_catalog.', maxLength: 10 },
    name: { type: 'string', description: 'The name for the order, if they gave one.', maxLength: 80 },
  },
  run: async ({ db, scope, args, phone, customer }) => {
    const own = [scope.tenantId, scope.companyId], units = Number(args.units)
    if (!Number.isInteger(units) || units < 1) throw new OperationRefused('units_invalid', 'Ask how many cakes they want.')
    // El cerrojo, antes de mirar el cupo: quien confirma a la vez espera aquí y ya ve lo del otro.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['bakery:day', ...own, args.day])])
    const { rows: [offer] } = await db.query<{ weekday: string; cake: string; price: number; free: number }>(
      `SELECT to_char(d.day, 'FMday') AS weekday, c.name AS cake, c.price, d.capacity - (SELECT coalesce(sum(o.units), 0)::int
         FROM orders o WHERE o.tenant_id = $1 AND o.company_id = $2 AND o.day = d.day AND NOT o.cancelled) AS free
       FROM open_days d JOIN cakes c USING (tenant_id, company_id)
       WHERE d.tenant_id = $1 AND d.company_id = $2 AND d.day::text = $3 AND c.code = $4 AND d.orders_until > now()`, [...own, args.day, args.cake])
    if (!offer) throw new OperationRefused('not_offered', 'That cake or that day is not open for orders: read bakery_catalog again and offer what it lists.')
    if (offer.weekday !== args.weekday.toLowerCase()) throw new OperationRefused('weekday_mismatch', `${args.day} is a ${offer.weekday}: ask which day they mean.`)
    if (offer.free < units) throw new OperationRefused('day_full', `Not enough left that day (${offer.free}): offer what is left, if any, or another day from bakery_catalog.`, { free: offer.free })
    const { rows: [known] } = await db.query<{ name: string }>('SELECT name FROM customers WHERE tenant_id = $1 AND company_id = $2 AND ref = $3', [...own, customer])
    const name = args.name?.trim() || known?.name, ref = customer ?? randomUUID(), total = units * offer.price
    const date = new Intl.DateTimeFormat('es', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(args.day))
    if (!name) throw new OperationRefused('contact_required', 'New customer: ask for a name and prepare it again.')
    if (!customer) await db.query('INSERT INTO customers (tenant_id, company_id, ref, name, phone) VALUES ($1, $2, $3, $4, $5)', [...own, ref, name, phone])
    await db.query('INSERT INTO orders (tenant_id, company_id, id, customer_ref, name, cake, day, units, total) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [...own, randomUUID(), ref, name, args.cake, args.day, units, total])
    return { terms: `${units} × ${offer.cake} para el ${date}, a nombre de ${name}. Total: ${total} €.`, result: { cake: offer.cake, day: args.day, units, total_eur: total } }
  },
}
```
- `terms`, en español: lo lee el cliente, y el agente lo traduce si escribe en otro idioma. La frase del rechazo, en inglés, con la salida: qué ofrecer o qué preguntar. El código `unavailable` es de la base: no lo uses.
- Si el negocio atiende a cualquiera, al cliente nuevo ábrele ficha con su teléfono: si no, después no podrá preguntar por lo que acaba de pedir. Si solo atiende a los suyos (socios, alumnos), no abras ninguna: sin `customer`, rechaza con `not_a_member` y que pida al negocio que apunte o corrija su número.
- Si ya la tiene (`customer`), no abras otra: con dos fichas del mismo teléfono, la base ya no le deja hacer nada. Impídelo también en la pantalla, con un índice único de instancia, empresa y teléfono normalizado.
- Por aquí no hay usuario de Pimia: en las tablas donde escribe el cliente, `created_by` admite vacío, y vacío quiere decir «lo pidió el propio cliente».
- La carrera: si solo cabe uno (una hora, una mesa), basta un índice único: `INSERT … ON CONFLICT DO NOTHING` y, si no entra ninguna fila, `OperationRefused`. Con cupos o ratos que se pisan, el cerrojo, y la pantalla del negocio que apunta lo mismo lo toma también, dentro de su transacción: si no, se pierde por ese lado.
- Para anular o cambiar, `destructive: true`, y comprueba en el `WHERE` que es de ese cliente.

## 4. La prueba
Va en `tests-db/`, no en `tests/`: `__KIT__/bin/check-module.sh` la pasa con un PostgreSQL de verdad. Todos los ficheros de esa carpeta comparten base: cada uno usa su propia instancia (`tenantId`), o sus filas chocan.
```ts
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { migrate, readMigrations } from '@dvi-base/module'
import { BASE_MIGRATIONS, testClient } from '@dvi-base/module/testing/client-door'
import { manifest } from '../src/server/api'
import { clientDoor as door } from '../src/server/client-queries'
const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!, { schema } = manifest
const pool = new pg.Pool({ connectionString: runtimeUrl, options: `-c search_path=${schema}` }), scope = { tenantId: 'door', companyId: '1' }
before(async () => {
  const migrations = readMigrations(fileURLToPath(new URL('../migrations', import.meta.url)))
  await migrate({ ownerUrl, runtimeRole: new URL(runtimeUrl).username, schema, migrations, baseMigrations: BASE_MIGRATIONS })
  await pool.query(`INSERT INTO cakes (tenant_id, company_id, code, name, price) VALUES ('door', '1', 'cheese', 'Tarta de queso', 24)`)
  await pool.query(`INSERT INTO open_days (tenant_id, company_id, day, capacity, orders_until) VALUES ('door', '1', '2090-01-06', 3, '2090-01-05')`)
})
after(() => pool.end())
test('quedan tres y dos clientes confirman dos a la vez: entra uno', async () => {
  const both = await Promise.all(['+447700900123', '+447700900456'].map(phone => testClient({ door, schema, ownerUrl, pool, scope, phone })))
  const args = { cake: 'cheese', units: '2', day: '2090-01-06', weekday: 'friday', name: 'Marta' }
  const prepared = await Promise.all(both.map(client => client.call('bakery_prepare_order', args)))
  for (const client of both) client.nextMessage()
  const replies = await Promise.all(both.map((client, i) => client.confirm('bakery_confirm_order', String(prepared[i].proposal_id))))
  assert.deepEqual(replies.map(reply => (reply.error as { code: string } | undefined)?.code ?? 'done').sort(), ['day_full', 'done'])
})
```
Está bien si además pruebas: cada rechazo con su código; que el segundo pedido del mismo teléfono no abre otra ficha; que lo confirmado sale después en la consulta `customer` de ese cliente y no en la de otro; y que sin `phone` esa consulta da `{ identified: false }` y `tools()` no ofrece la operación. Quita un momento el cerrojo, o el índice único: la prueba de la carrera tiene que fallar.

Si es lo primero que el módulo ofrece por aquí, di en el PR que falta conectar el canal: la clave la crea quien lleva el servidor (`AGENTS.md` §2).
