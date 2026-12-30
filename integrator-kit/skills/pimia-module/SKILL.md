---
name: pimia-module
description: "Úsala cuando pidan que el negocio pueda apuntar, llevar o controlar algo nuevo, o cambiar lo que ya hay: «que se puedan llevar los pedidos», «añade un estado», «guarda también la fecha de entrega». De la petición a tablas, rutas, pantallas y pruebas."
---

# Hacer o ampliar un módulo

La base que usa este módulo está en `__KIT__/base-check`, solo para leer. Si esta guía y esa copia no dicen lo mismo, manda la copia. Lo que preguntan o piden los clientes del negocio hablando con un agente va en la guía `pimia-customer-door`; si el encargo no lleva nada de eso, no toques `client-queries.ts` y dilo en el PR.

## 1. Decide antes de escribir

Contesta a esto en pocas líneas; luego va en el PR.

- **Qué cosas hay.** Una tabla por cada cosa con vida propia (un pedido). Lo que solo describe a otra es una columna. Si con una tabla basta, una.
- **Qué estados tiene y quién los cambia.** No se borra nada: quitar algo es otro estado (`cancelled`) o una fecha (`cancelled_at`).
- **Qué decide cada negocio.** Horarios, precios o plazas son datos suyos: tabla y pantalla, no constantes. El mismo módulo sirve a muchas empresas.
- **Las personas del negocio** (clientes, socios). Pimia todavía no se las da al módulo. Si solo hay que saber quién fue, basta un texto con su nombre. Si hay que elegirlas de una lista, ver lo de cada una o que pregunten por un agente, tabla propia, con su teléfono y su prefijo.
- **Qué no puede pasar nunca.** Va en la tabla, con `CHECK` o un índice único. Mirar antes de guardar no basta: dos personas pueden guardar a la vez.
- **Quién lo hizo.** `created_by` es solo un id, y después no hay dónde preguntar el nombre. Si la pantalla lo enseña, guarda también `session.userName`.
- **Quién puede.** Pimia da todos los permisos de `scopes` a todas las personas de la empresa (`__KIT__/base-check/docs/contrato-embebido.md`, 4.4), y la sesión no dice su cargo. Si solo unas pueden ver o hacer algo, lo guarda y lo comprueba el módulo, por `session.userId`.

Si el encargo no lo aclara, elige lo más simple que se pueda ampliar después y di en el PR qué has supuesto.

## 2. El orden, con su ejemplo

Copia la forma de `__KIT__/base-check/examples/notes`:

| Paso | Fichero | En qué fijarte |
| --- | --- | --- |
| Tabla | `migrations/0001_notes.sql` | Los topes en `CHECK`; los índices empiezan por `tenant_id, company_id`. El ejemplo no lleva la marca `-- dvi:additive`; la tuya, si solo añade, sí |
| Almacén | `src/server/notes.ts` | La validación, en una función aparte (`validateNote`) que se prueba sin base de datos. `create` repetible, `update` con `version`, `list` con límite |
| Rutas | `src/server/api.ts` | `isUuid` antes de consultar. Lo de otra empresa es `404`, igual que lo que no existe |
| Pantallas | `src/ui/screens.tsx` | Sigue la guía `pimia-screens` |
| Ejemplos | `seeds/0001_example.sql` | Fechas con `now() - interval …`, para que no envejezcan. Pon alguno en la empresa 3: así se ve que no se mezclan |

Lo que se escapa:

- Un módulo recién creado no trae `scopes` en `module.json`. Añádelos (`orders:read`, `orders:write`): exigir uno sin declarar contesta `503`.
- `tenant_id` y `company_id` van en **todos** los `WHERE`: también en cada tabla de un `JOIN`, en subconsultas y en recuentos.
- Una clave ajena lleva las tres columnas: `FOREIGN KEY (tenant_id, company_id, order_id) REFERENCES orders (tenant_id, company_id, id)`.
- `bigint` y `numeric` llegan de `pg` como texto, y `date` como `Date`, que al pasar a JSON puede cambiar de día. Conviértelos en la consulta: `version::int`, `due_on::text`. El dinero, en céntimos y entero. Una hora de `datetime-local` llega sin zona: `$1::timestamp AT TIME ZONE 'Europe/Madrid'`. Para comparar con hoy, `(now() AT TIME ZONE 'Europe/Madrid')::date`: `current_date` va en UTC y de madrugada da el día anterior.
- Varias escrituras que van juntas: `modulePool().connect()`, `BEGIN` y `COMMIT` en esa conexión, `ROLLBACK` si algo falla y `release()` en un `finally`. Con el pool, cada consulta puede ir por otra. El almacén acepta la conexión en lugar del pool, pero ahí el `create` del ejemplo no vale: tras un `INSERT` que falla, la transacción ya no admite más consultas. Usa `INSERT … ON CONFLICT (tenant_id, company_id, id) DO NOTHING RETURNING …` y, si no devuelve fila, busca la que había.
- `isUniqueViolation` no dice qué índice ha saltado. Si la tabla tiene otro además de la clave, busca primero la fila con ese id: si está, es un alta repetida; si no, ha saltado tu regla. Lanza un `Conflict` que diga qué pasa y qué hacer: «Ya la tiene Carmen. Márcala como devuelta antes de prestarla».
- Un cambio de estado lleva su propia ruta: `POST /api/orders/:orderId/deliver`, con la `version` que vio la persona. En la consulta, `UPDATE … WHERE … AND version = $4 AND delivered_at IS NULL`. Si no cambia ninguna fila y el pedido existe, `Conflict`; si no existe, `404`.

## 3. Migraciones que no rompen lo instalado

- La que ya está en `main` no se toca: donde se haya instalado, el módulo no arrancaría. La única excepción es añadirle la marca si aún no se ha instalado en ningún sitio. La de tu rama, sí se toca. Si `main` ha usado tu número entretanto, renumera la tuya.
- Con la marca vale: tabla nueva, con todos sus `CHECK` e índices, también únicos; y en una tabla que ya existía, columna que admite vacío o con `DEFAULT` (también con su `CHECK`) e índice no único. `CREATE TABLE` va sin `IF NOT EXISTS`.
- **Añadir un valor a un `CHECK` de estados no es solo añadir**: hay que quitar el `CHECK` y poner otro. Piensa los estados al crear la tabla o guarda lo nuevo en su propia columna.
- Si no puede llevar la marca, dilo en el PR: esa versión hay que instalarla a mano, y volver a la anterior pierde lo apuntado después.
- En una ampliación, prueba el salto en un esquema aparte: `migrate` con `migrations.slice(0, -1)`, unas filas como las de un negocio, `migrate` con todas, y que se sigan leyendo.

## 4. Pruebas

`tests/*.test.ts`: validación y reglas, sin base de datos. `tests-db/*.test.ts`: tablas y rutas contra un PostgreSQL desechable. Esta segunda carpeta no viene creada, y **sin ella la comprobación da bien aunque tu SQL esté roto**. Sus ficheros comparten base y van uno tras otro. Este arranque sirve tal cual; cambia las rutas por las tuyas:

```ts
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { closeModulePool, configureStore, migrate, readManifest, readMigrations, type Handler } from '@dvi-base/module'
import { createPimiaDouble, LUCIA } from '@dvi-base/pimia-double'
import moduleJson from '../module.json' with { type: 'json' }

const { owner, key, schema, scopes } = readManifest(moduleJson)
const ownerUrl = process.env.TEST_PG_OWNER_URL!, runtimeUrl = process.env.TEST_PG_RUNTIME_URL!
const migrations = readMigrations(join(import.meta.dirname, '..', 'migrations'))
await migrate({ ownerUrl, runtimeRole: new URL(runtimeUrl).username, schema, migrations })
configureStore(schema, { DATABASE_URL: runtimeUrl })
const PIMIA_BASE_URL = 'https://pimia.test.invalid', PIMIA_TENANT_ID = 'demo'
const double = createPimiaDouble({ owner, key, baseUrl: PIMIA_BASE_URL, tenantId: PIMIA_TENANT_ID })
await new Promise<void>(resolve => double.listen(0, '127.0.0.1', resolve))
Object.assign(process.env, { PIMIA_BASE_URL, PIMIA_TENANT_ID, PIMIA_DOUBLE_URL: `http://127.0.0.1:${(double.address() as AddressInfo).port}` })
const { handlers } = await import('../src/server/api') // después de poner las variables: las lee al cargarse
after(async () => { await closeModulePool(); double.close() })

/** Llama a un handler como Lucía, que trabaja en las empresas 1 y 2. */
async function call(handler: Handler, company: number, params: Record<string, string> = {}, body?: object, query = '') {
  const { token } = double.issue({ person: LUCIA.id, company, tenant: PIMIA_TENANT_ID, scopes })!
  const headers = { authorization: `Bearer ${token}`, company: String(company) }
  const reply = await handler(new Request(`http://module.invalid/${query}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), params)
  return { status: reply.status, ...await reply.json() }
}

test('la otra empresa no ve el pedido', async () => {
  const id = randomUUID()
  assert.equal((await call(handlers.orders.POST, 1, {}, { id, customer: 'Bar Central' })).status, 201)
  assert.equal((await call(handlers.order.GET, 2, { orderId: id })).status, 404)
})
```

`call` sirve también para un `PUT`: aquí el método no cuenta. Una lista con filtro: `call(handlers.orders.GET, 1, {}, undefined, '?status=open')`. Prueba además el alta repetida, la edición con la versión vieja (`409`), cada campo que falla (`422`) y cada cambio de estado que no se permite. Un `503 unavailable` es que tu código ha lanzado un error, o que falta declarar el permiso; la base no dice cuál. Llama al almacén directamente y lo verás. Más ejemplos: `__KIT__/base-check/packages/module/tests-db/notes.test.ts`.

## 5. Comprobar

Desde la raíz del módulo, `"__KIT__/bin/check-module.sh"`. Dice `bien` o `FALLA` en Tipos, Pruebas, Pantallas y Base de datos (esta pide Docker).

- Si no sale la línea «Base de datos», es que no hay ningún `tests-db/*.test.ts`.
- Los datos de `seeds/` no los comprueba nadie, y si fallan no arranca la vista previa. Aplícalos dos veces en una prueba de `tests-db/`, con `modulePool().query(readFileSync(…, 'utf8'))`.
- «Tipos» no mira `tests/` ni `tests-db/`. «Pantallas» solo dice que compilan: míralas.
- Aquí no funcionan `npm install`, `npm test` ni `npm run up`: los paquetes están en la copia de la base.
- No cambies nada en `base-check`: aquí daría bien y en GitHub, que parte de la base limpia, fallaría.

## 6. Si falta algo en la base

La base no da subida de ficheros (el cuerpo es JSON de 64 KB como mucho), `DELETE`, tareas a una hora fija ni correo. No lo copies ni lo parchees: entrega lo que se pueda sin ello y pide el resto en el PR, con qué hace falta y para qué.

## 7. Qué dejas en el PR

Qué puede hacer ahora la persona; cómo probarlo, paso a paso; qué has supuesto; migraciones nuevas y si llevan la marca; qué no has podido comprobar; qué falta en la base.
