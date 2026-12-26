# La entrada de clientes (`POST /mcp`) como pieza de la base

**Fecha:** 26/12/2026. **Commit:** `4b7798d`, sobre `main` `42f0dd5`.
**Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md). Salidas completas: [`salida.txt`](salida.txt).

## Las pruebas de cierre

| Lo que había que demostrar | Dónde | Resultado |
| --- | --- | --- |
| Un módulo recién creado con `new-module` contesta por HTTP a `tools/list` y a su consulta de ejemplo con las cabeceras exactas de Muse, contra PostgreSQL real | `packages/module/tests-db/client-door-template.test.ts` (4 pruebas) | Pasa. Las dos respuestas están en `salida.txt` (`ℹ tools/list → 200 …`) |
| Con una clave ausente, falsa o retirada: 401 y no se consulta nada más | `tests-db/client-door.test.ts` y `tests/client-door.test.ts` | Pasa. Un espía del pool comprueba las sentencias: ninguna si falta la clave o no tiene forma de clave; si tiene forma, solo la búsqueda de su huella. No hay candidatos, ni consulta, ni transacción |
| La clave de una empresa no ve los datos de otra | `tests-db/client-door.test.ts` | Pasa, también con el teléfono de un cliente de la otra empresa |
| `customer` con teléfono verificado: con un solo cliente, sí; con ninguno, con dos, con el mismo final y otro prefijo, o con el número guardado sin prefijo, no | `tests-db/client-door.test.ts` (candidatos por SQL) y `tests/client-door.test.ts` | Pasa |
| `app_connection` no identifica al cliente aunque llegue un `Contact-Phone` | ídem | Pasa |
| La conexión y el cliente van por separado: con un teléfono verificado que no está en la ficha, `connection` contesta y `customer` da `{"identified": false}` | `tests-db/client-door.test.ts` («el caso que lo motivó») y `tests/client-door.test.ts` | Pasa. También con dos clientes con ese número |
| Cada consulta recibe solo lo suyo: `connection`, la referencia de la conexión (con `app_connection` o con `phone`); `customer`, la del cliente; y los candidatos solo se buscan para `customer` | `tests/client-door.test.ts` y `tests-db/client-door.test.ts` | Pasa: se comprueban las claves exactas del contexto de cada consulta y las sentencias que llegan a la base |
| El rol de ejecución no puede crear ni cambiar claves | `tests-db/client-door.test.ts` | Pasa: `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `ALTER` y `DROP POLICY` fallan o no tocan nada |
| Una base con un módulo ya migrado se actualiza bien, y la imagen anterior del módulo sigue lista sobre ella | `tests-db/client-door-upgrade.test.ts` | Pasa. Usa como imagen anterior el código de `main` `42f0dd5`, sacado con `git archive`. También comprueba que, si el `migrate` anterior vuelve a conceder escritura, el rol de ejecución sigue sin poder escribir claves |
| Un módulo nuevo construye en su primer push, también la imagen de producción, ya con la entrada | `tests-new-module/` con `DVI_CHECK_IMAGE=1` | Pasa (12/12) |
| Todo lo que ya había | `npm test`, `npm run test:db`, `npm run typecheck`, `npm run test:new-module` | 127/127 (116 de `main` + 11), 33/33 (17 de `main` + 16), sin errores y 12/12 |

Resumen de las órdenes (la salida entera está en `salida.txt`):

```
npm run typecheck                      → tsc -p tsconfig.json --noEmit, salida 0, sin errores
npm test                               → ℹ tests 127 · pass 127 · fail 0
npm run test:db                        → ℹ tests 33 · pass 33 · fail 0
DVI_CHECK_IMAGE=1 npm run test:new-module → ℹ tests 12 · pass 12 · fail 0
```

Los teléfonos de las pruebas son del rango que el regulador británico reserva para ficción (`+44 7700 900xxx`), o
números que no son válidos a propósito.

## En Docker, con `examples/notes` y la imagen de producción

`examples/notes` se levantó con su compose en un proyecto propio. `migrate` y `module` usaron la imagen de producción
(target `module` del Dockerfile, con `NODE_ENV=production` y la revisión del commit). El recorrido entero se hizo contra
el contenedor:

1. `migrate` aplica primero `0001_client_keys` de la base y luego `0001_notes` del módulo.
2. `/readyz` responde `ready`, y `/api/version` sigue enumerando solo `0001_notes`.
3. `client-key create` enseña la clave una vez.
4. Con las cabeceras de Muse, `tools/list` y `tools/call notes_status` responden 200, también con
   `Contact-Verification: phone` y un teléfono de ficción. Un argumento que la consulta no declara recibe `-32602`.
5. Sin clave o con una falsa, 401.
6. `client-key list` da el id; tras `revoke`, 401.
7. La clave no aparece en los registros del contenedor, y las rutas de la API siguen como antes.

La transcripción está al final de `salida.txt`, con la clave tapada. Al acabar se borraron los contenedores, el volumen y
las imágenes de ese proyecto.

## Mutaciones: ¿las pruebas fallan si se rompe la regla?

Cada fila cambia el código en un punto (M17, en dos líneas: sin buscar el cliente, la mutación no cambiaría nada),
ejecuta la prueba que debe cazarla y deja el árbol como estaba (`git checkout -- <fichero>`). Las 21 se cazan contra el
commit `4b7798d`. M19 deja la conexión solo para `app_connection`: quien demuestra su teléfono perdería lo de su
conexión.

| | Fichero | Cambio | Prueba que falla |
| --- | --- | --- | --- |
| M1 | `base-migrations.ts` | sin seguridad por filas en `base_client_keys` | «una base con el módulo ya migrado se actualiza bien, y la imagen anterior sigue lista sobre ella» |
| M2 | `migrations.ts` | no quita `INSERT`/`UPDATE` en las tablas `base_` | «el rol de ejecución solo lee las claves y el historial de la base» · «una base más nueva» |
| M3 | `client-door.ts` | basta con uno o más clientes (`matches.size >= 1`) | «quién pregunta lo decide identifyClient» · «tools/call» |
| M4 | `client-door.ts` | compara solo los últimos 9 dígitos | «quién pregunta lo decide identifyClient» · «tools/call» |
| M5 | `client-door.ts` | a un teléfono sin prefijo le pone uno (`+44`) | «customer con teléfono verificado» |
| M6 | `client-door.ts` | una consulta `anyone` recibe la conexión | «tools/call» |
| M7 | `client-door.ts` | un `Contact-Phone` identifica al cliente aunque la verificación sea `app_connection` | «customer con teléfono verificado» |
| M8 | `client-door.ts` | lee el cuerpo antes de validar la clave | «sin clave válida, 401 y no se mira nada más» |
| M9 | `server.ts` | las cabeceras del canal llegan a todas las rutas | «POST /mcp solo existe con entrada de clientes, y solo ahí llegan las cabeceras del canal; el dominio no la sustituye» |
| M10 | `client-door.ts` | `BEGIN` en vez de `BEGIN READ ONLY` | «las consultas solo leen» |
| M11 | `diagnostics.ts` | `/readyz` no mira el historial de la base | «una base con el módulo ya migrado se actualiza bien, y la imagen anterior sigue lista sobre ella» |
| M12 | `client-door.ts` | cualquier clave con forma de clave entra | «clave ausente, falsa o retirada» · «la clave de una empresa no ve los datos de otra, ni encuentra a sus clientes» |
| M13 | `server.ts` | el handler del dominio puede sustituir al de `/mcp` | «POST /mcp solo existe con entrada de clientes, y solo ahí llegan las cabeceras del canal; el dominio no la sustituye» |
| M14 | `start.ts` | con la lista de consultas vacía también hay `/mcp` | «un módulo que no declara consultas» |
| M15 | `client-door.ts` | acepta nombres sin el esquema delante | «lo que declara el módulo se comprueba» · «si lo que declara el módulo no cumple, el módulo no arranca y dice qué falla» |
| M16 | `migrations.ts` | el historial de la base no tolera migraciones más nuevas | «una base más nueva» |
| M17 | `client-door.ts` | una consulta `connection` recibe la referencia del cliente en vez de la de la conexión (y para eso busca el cliente) | «tools/call» |
| M18 | `client-door.ts` | se buscan candidatos también para las consultas `connection` | «tools/call» |
| M19 | `client-door.ts` | la conexión solo con `app_connection`: con `phone` se pierde | «connection, con las cabeceras de Muse» · «el caso que lo motivó» |
| M20 | `client-door.ts` | una consulta `customer` recibe también la conexión | «tools/call» |
| M21 | `client-door.ts` | cualquier verificación con `Contact-Address` da la conexión | «quién pregunta lo decide identifyClient» · «tools/call» |

## Adaptaciones a `main` `42f0dd5`

- La prueba de actualización fija la base anterior en `42f0dd5`, el `main` justo antes de este cambio. Compila esa base
  desde git, así que necesita el historial completo. Por eso el job `base` de la CI hace el checkout con
  `fetch-depth: 0`. En un clon superficial, la prueba falla y dice qué falta.
- El resto se aplicó sin conflictos sobre los cambios de `main`: anfitriones como lista exacta, `module-lock`,
  versiones por etiqueta, registro sin clave y `.dvi/documentos.yml`. `tests-new-module` y
  `tests/register-workflow.test.ts` pasan sin tocarlos.

## Decisiones tomadas sin preguntar

1. **Las tablas de la base solo existen si el módulo declara consultas.** Sin entrada, `migrate`, `/readyz` y la base
   quedan como antes, línea a línea.
2. **El historial de la base tolera migraciones de la base más nuevas**, en `migrate` y en `/readyz`. Así, volver a una
   imagen anterior no la deja «no lista».
3. **Seguridad por filas, solo con política de lectura**, en `base_client_keys` y `base_migrations`, además de quitar
   `INSERT` y `UPDATE`. El `migrate` anterior concede `INSERT, UPDATE` en todas las tablas del esquema; sin esto, una
   vuelta atrás dejaría al rol de ejecución escribir claves. La prueba de actualización lo demuestra.
4. **Cada consulta corre en una transacción `READ ONLY`**: todas se anuncian con `readOnlyHint: true`, y así es verdad.
5. **Claves:**
   - Una empresa puede tener varias claves, lo que permite cambiarla sin corte.
   - Retirar una clave la borra.
   - El `id` son las 12 primeras cifras hexadecimales de la huella.
   - La orden es `client-key create|list|revoke`. Se recomienda lanzarla con `docker compose exec`, para que la clave no
     quede en los registros.
6. **Teléfonos:**
   - El de la cabecera tiene que venir ya en E.164 estricto.
   - El que apuntó el negocio se normaliza: se quitan espacios, puntos, guiones y paréntesis, y `00` cuenta como `+`.
   - No se adivina el país.
7. **La conexión y el cliente van por separado.** La conexión llega con `app_connection` y con `phone`; el cliente, solo
   con `phone`. El conector no sabe para quién es cada consulta y mandará `phone` en todas las llamadas de una conexión
   que haya demostrado su teléfono. Así, quien lo demuestra no deja de ver lo de su conexión, aunque su número no esté
   en la ficha. Cada consulta recibe solo lo suyo, y los candidatos solo se buscan para `customer`.
8. **Cabeceras del canal:**
   - `Contact-Address` pasa tal cual: ASCII visible, como mucho 200 caracteres.
   - `Channel` no se valida ni se usa.
   - Las consultas no reciben `Accept-Language`.
9. **Descripciones de las consultas en inglés**, porque las lee el modelo. La de ejemplo dice que no sirve para
   horarios, precios ni reservas.
10. **Fuera de la fase 1:**
    - No hay `initialize`.
    - No hay límite de peticiones por clave: lo pone el conector.
    - No se guardan vínculos entre conexiones y clientes.
11. **Errores:**
    - Lo que no es JSON-RPC: 400 con cuerpo JSON-RPC.
    - Respuesta de más de 64 KB: `-32603`.
    - Consulta que falla o no devuelve un objeto: 503 sin detalles.
12. **El handler de `/mcp` es de la base.** El del dominio no lo puede sustituir, y una declaración mal hecha para el
    arranque con un mensaje que dice qué falla.

## Lo que no se ha verificado

- **Una llamada real desde Muse.** El contrato se ha probado con las cabeceras y el cuerpo exactos que envía su
  conector, pero no contra su servicio. Lo que mandará cuando el teléfono esté demostrado (`phone`, la misma
  `Contact-Address` y el `Contact-Phone`) se ha probado tal como se espera, sin el conector.
- **Un despliegue en un servidor real**, ni la orden `client-key` dentro de él. La imagen de producción sí se ha
  ejecutado, en local.
- **Otros canales** distintos de Muse.
- **Hoy, por Muse, las consultas `customer` contestan siempre `{"identified": false}`**, porque su conector solo envía
  `app_connection`. Hace falta que el conector pase el teléfono verificado.
