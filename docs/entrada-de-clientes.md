# La entrada de clientes (`POST /mcp`)

Por aquí pregunta el **cliente** del negocio desde su propio asistente. Hoy, Muse: el cliente pregunta a su Muse, el
conector de Muse pasa la pregunta a la app del negocio y devuelve la respuesta. Otros canales podrán usar la misma
entrada.

La entrada es una pieza de la base. Quien construye el módulo solo declara sus consultas. La base se encarga de la clave
de la empresa, de saber quién pregunta y de que cada consulta llegue solo a quien debe. Código:
`packages/module/src/client-door.ts`, `client-keys.ts` y `base-migrations.ts`.

## Cuándo existe

Solo si el módulo declara consultas al arrancar: `startModule({ …, clientDoor })` con al menos una en
`clientDoor.queries`. La plantilla la trae puesta (`src/server/client-queries.ts`). Sin consultas, o con la lista
vacía, `/mcp` es 404 y el módulo se comporta exactamente igual que antes: el mismo `migrate`, el mismo `/readyz` y
ninguna tabla de la base.

## El contrato con quien llama

Es el del conector de Muse, y el que tendrá que seguir cualquier otro canal:

- **Transporte.** MCP por HTTP sin estado: un `POST /mcp` por llamada, con `tools/list` y `tools/call`, en JSON-RPC 2.0.
  Un aviso (sin `id`) recibe `202` sin cuerpo.
- **Respuesta.** La respuesta útil va en `result.structuredContent`, que es el objeto que devuelve la consulta. También
  va en `result.content` como texto, y `isError` es `false`.
- **Errores de quien llama.** Unos argumentos que no casan con lo declarado (de más, que no son texto, demasiado largos
  o que faltan) se contestan con el error JSON-RPC `-32602`. Una consulta desconocida, también. Un método desconocido
  es `-32601`. Lo que no es JSON-RPC recibe `400`.
- **Errores de la app.** Una consulta que falla da `503` sin detalles. Una respuesta de más de 64 KB es el error
  `-32603`.
- **Lo que admite el conector.** Muestra solo las consultas con `readOnlyHint: true`. Por eso todas se anuncian así, y la
  base las ejecuta en una transacción de solo lectura: una consulta que intenta escribir falla. Admite como mucho 32
  consultas, así que un módulo que declara más no arranca. Y no pasa respuestas de más de 64 KB.

Cabeceras que llegan al handler, **solo en esta ruta**: `Authorization: Bearer <clave>`, `Channel`,
`Contact-Verification`, `Contact-Address`, `Contact-Phone`, `Contact-External-Id`, `Organization-Address` y
`Accept-Language`. Hoy Muse envía `Channel: muse`, `Contact-Verification: app_connection` y
`Contact-Address: muse:<32 hex>`. La entrada no admite solo `muse`: el canal no se filtra. Un conector que recibe al
cliente en un canal que trae su teléfono, como WhatsApp, envía `Contact-Verification: phone` y `Contact-Phone`, y
necesita una clave que se lo permita (ver «Qué puede afirmar cada clave»).

## Quién llama: la clave de la empresa

Cada clave abre **una sola empresa** de una instancia, y de ella sale el ámbito (`tenantId`, `companyId`) que reciben
las consultas. En la base solo queda su huella SHA-256 (`base_client_keys`).

Con una clave ausente, falsa o retirada, la respuesta es `401` y no se mira nada más: ni el cuerpo ni las cabeceras del
canal. Si la clave ni siquiera tiene la forma de una clave, tampoco se consulta la base.

La crea y la retira el operador del servidor, con el rol propietario (`DATABASE_OWNER_URL`). Esa contraseña solo la
lleva el servicio `migrate`, nunca `module`, que es el que atiende peticiones: por eso la orden se lanza en un contenedor
de `migrate`, que se borra al terminar.

```sh
export DVI_IMAGE=$(docker inspect --format '{{.Config.Image}}' <proyecto>-module-1)   # la imagen que está en marcha
docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key create --tenant <instancia> --company <empresa> --caller <quién llama> [--verifies phone]
docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key list
docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key revoke --id <id>
```

- `create` escribe una línea JSON con la clave (`key`) y su `id`. La clave se enseña esa vez y no más: se entrega a
  quien configura el conector, por un canal seguro, y no se guarda en ningún sitio más.
- `--caller` es el nombre del conector que la usará (`muse`, `whatsapp`…). Una clave por conector: así se retira la de
  uno sin cortar a los demás.
- `list` da `id`, instancia, empresa, quién llama, si puede afirmar teléfonos y fecha de alta, nunca la clave. Las claves
  creadas antes de que existiera `--caller` salen con `caller: null`.
- `revoke` la retira: desde ese momento, `401`.

La clave solo se entrega a un conector de Pimia. Y vale hasta que se retira a mano con `revoke`, aunque el negocio deje
de tener el módulo.

El `id` son las 12 primeras cifras hexadecimales de la huella: sirve para nombrarla, no para entrar. Con `run --rm`, el
contenedor se borra al terminar, con sus registros. Para cambiar una clave, se crea la nueva, se entrega y se retira la
vieja.

### Qué puede afirmar cada clave

A quien presenta una clave creada con `--verifies phone`, la entrada le cree cuando dice que un teléfono está
verificado, y con eso enseña lo que el negocio tiene de ese cliente. Se pone solo a la del conector que lo comprueba de
verdad: por ejemplo, el que recibe el mensaje de WhatsApp de ese número.

Con las demás claves, `Contact-Verification: phone` es `403` (`phone_not_allowed`), sin leer el cuerpo ni ejecutar nada.
No se contesta `{"identified": false}` a propósito: es un error al configurar el conector, y callado parecería que el
negocio no conoce a nadie. Las claves que ya existían no pueden afirmar teléfonos.

## Quién pregunta: una sola función

`identifyClient` decide quién pregunta a partir de las cabeceras que pone el conector. Las envía de servidor a
servidor, así que el modelo no las ve ni las escribe. Da dos cosas **independientes**, la conexión (`connection`) y el
cliente (`customer`): pueden llegar las dos, una sola o ninguna.

1. **El cliente, con el teléfono verificado.** Solo con `Contact-Verification: phone` y un `Contact-Phone`
   internacional válido (E.164, `+447700900123`). El módulo declara cómo obtener sus clientes candidatos
   (`customerCandidates`) a partir de las seis últimas cifras, cada uno con su referencia y el teléfono tal como lo
   apuntó el negocio. No recibe el número entero: si lo devolviera como teléfono de un candidato, para «arreglar» uno
   guardado sin prefijo, identificaría a quien no es. **La comparación la
   hace la base**: normaliza ese teléfono (quita espacios, puntos, guiones y paréntesis, y acepta `00` en lugar de
   `+`), compara el número entero con su prefijo y exige **exactamente un cliente**. Si hay cero, si hay varios o si el
   teléfono está guardado sin prefijo internacional, no hay cliente identificado. El mismo final de número con otro
   prefijo no casa. **El país no se adivina**: la pantalla del módulo se lo pide a quien apunta el teléfono, y
   `normalizePhone` dice si el número está completo.
2. **La conexión que vuelve.** Con `Contact-Verification: app_connection` o `phone`, una `Contact-Address` válida es
   la referencia opaca y estable de la conexión. Reconoce a la conexión, pero no dice qué cliente es: con
   `app_connection` no hay cliente, aunque llegue también un `Contact-Phone`. Demostrar el teléfono no cambia la
   conexión: quien lo demuestra sigue viendo lo de su conexión, aunque su número no esté en la ficha.
3. **Cualquier otra verificación**, o ninguna, no da ni conexión ni cliente, aunque lleguen las demás cabeceras.
   Tampoco identifican un teléfono sin verificar ni un `Contact-External-Id`.

Un nombre, un teléfono o un código que lleguen **como argumentos** no identifican nunca a nadie.

## Para quién es cada consulta

Cada consulta lo declara en `audience`, y la base lo hace cumplir antes de ejecutarla:

| `audience` | Para qué | Qué recibe además de `db`, `scope` y `args` |
| --- | --- | --- |
| `anyone` | Lo que no es personal | Nada de quien pregunta: no puede personalizar por error |
| `connection` | Lo que haya hecho esa conexión | `connection`: la referencia de la conexión, nunca la del cliente |
| `customer` | Lo que el negocio tenía apuntado de ese cliente | `customer`: la referencia del cliente identificado, nunca la de la conexión |

Una consulta `connection` exige la conexión, y una `customer`, el cliente. Si falta, la respuesta es
`{"identified": false}` y nada más, y la consulta no se ejecuta. La entrada no explica cómo identificarse: eso lo dice
cada conector. Los candidatos solo se buscan para las consultas `customer`.

`anyone` y `connection` también reciben `db`, y ahí quien pregunta puede ser cualquiera: cada consulta filtra por el
`scope` de la clave, y no busca por un nombre, un teléfono ni un código que lleguen en los argumentos.

Las consultas se llaman como el esquema del módulo seguido de un guion bajo (`notes_…`), porque un negocio podrá tener
varias apps. Si una no cumple, el módulo no arranca y dice cuál.

## Las tablas de la base

Van en el esquema del módulo, con el prefijo `base_`, y llevan **su propio historial**, `base_migrations`, aparte del
del módulo. Así las migraciones de cada módulo se siguen numerando desde `0001` sin huecos.

- Las aplica el mismo `migrate`, bajo el mismo cerrojo y antes que las del módulo. Escribe una línea más:
  `{"step":"base_migrations",…}`.
- Su SQL viaja dentro de `server.cjs`.
- `/readyz` las comprueba. `/api/version` no las enumera: dice lo mismo que antes, porque lo lee el DVI.
- El rol de ejecución solo las lee. El migrador le quita `INSERT` y `UPDATE`, y además llevan seguridad por filas con
  solo política de lectura. Esa política sigue valiendo si, al volver a una imagen anterior, su `migrate` le concede
  escribir en todas las tablas del esquema.
- Esa imagen anterior no sabe qué puede afirmar cada clave: mientras esté en marcha, cree el teléfono de cualquiera de
  ellas, como antes.
- Son aditivas. Una imagen anterior del módulo sigue lista sobre una base ya actualizada, y una versión de la base
  tolera las migraciones de la base que no conoce. Así se puede volver atrás.

## Lo que no hace todavía

- **No guarda vínculos** entre conexiones y clientes: la referencia que llega basta.
- **Muse aún no envía un teléfono verificado.** Hoy su conector solo manda `app_connection`, así que por Muse las
  consultas `customer` contestan `{"identified": false}`. Funcionarán cuando el conector diga a la app el teléfono
  demostrado, que es un cambio del conector, no de la base. Las `anyone` ya funcionan. Las `connection` también, pero
  por esta entrada todavía no se escribe nada, así que de momento no tienen qué enseñar.
- No admite `initialize` ni otros métodos de MCP: el contrato del conector son `tools/list` y `tools/call`.
- Las consultas no reciben `Accept-Language` ni `Channel`. Llegan al handler, pero ninguna regla las usa todavía.
- No limita las peticiones por clave: lo hace el conector.
