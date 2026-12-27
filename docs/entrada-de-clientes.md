# La entrada de clientes (`POST /mcp`)

Por aquí habla el **cliente** del negocio con la app, a través de un agente: el suyo (Muse) o el que atiende el WhatsApp
del negocio. El conector de ese canal pasa la pregunta a la app y devuelve la respuesta.

La entrada es una pieza de la base. Quien construye el módulo solo declara dos listas:

- **consultas** (`queries`), que solo leen;
- **operaciones** (`operations`), que cambian algo, siempre en dos pasos: preparar y confirmar.

La base se encarga de la clave de la empresa, de saber quién pregunta, de que cada consulta llegue solo a quien debe y de
que nada cambie sin que el cliente haya visto antes las condiciones. Código: `packages/module/src/client-door.ts`,
`client-operations.ts`, `client-keys.ts` y `base-migrations.ts`.

## Cuándo existe

Solo si el módulo declara algo al arrancar: `startModule({ …, clientDoor })` con al menos una consulta en
`clientDoor.queries` o una operación en `clientDoor.operations`. La plantilla la trae puesta, con una consulta
(`src/server/client-queries.ts`). Con las dos listas vacías, `/mcp` es 404 y el módulo se comporta exactamente igual que antes: el mismo `migrate`, el mismo `/readyz` y
ninguna tabla de la base.

## El contrato con quien llama

Es el mismo para el conector de Muse, el de WhatsApp y cualquier otro canal:

- **Transporte.** MCP por HTTP sin estado: un `POST /mcp` por llamada, con `tools/list` y `tools/call`, en JSON-RPC 2.0.
  Un aviso (sin `id`) recibe `202` sin cuerpo.
- **Respuesta.** La respuesta útil va en `result.structuredContent`, que es el objeto que devuelve la consulta. También
  va en `result.content` como texto, y `isError` es `false`. Solo es `true` cuando una operación se rechaza (ver «Preparar
  y confirmar»).
- **Errores de quien llama.** Unos argumentos que no casan con lo declarado (de más, que no son texto, demasiado largos,
  que faltan o con un valor que no está en la lista) se contestan con el error JSON-RPC `-32602`. Una consulta
  desconocida, también. Un método desconocido es `-32601`. Lo que no es JSON-RPC recibe `400`.
- **Errores de la app.** Una consulta que falla da `503` sin detalles; por qué, en el registro (ver «Lo que queda escrito de
  un fallo»). Una respuesta de más de 64 KB es el error
  `-32603`.
- **Lo que admiten los conectores.** El de Muse muestra solo lo que lleva `readOnlyHint: true`. Todas las consultas se
  anuncian así, y la base las ejecuta en una transacción de solo lectura: una consulta que intenta escribir falla. Se
  admiten como mucho 32 herramientas, con nombres de 48 caracteres como mucho: un módulo que se pasa no arranca. Y no se
  pasan respuestas de más de 64 KB.
- **Lo que leen los agentes.** Sus motores cortan la descripción de cada herramienta a 1.024 caracteres. La de una
  consulta puede tener 1.000. La de una operación, menos, porque la base le añade detrás las reglas de los dos pasos y
  serían lo primero en cortarse: hoy, 614. Un módulo que se pasa no arranca, y el error dice el tope.

Cabeceras que llegan al handler, **solo en esta ruta**: `Authorization: Bearer <clave>`, `Channel`,
`Contact-Verification`, `Contact-Address`, `Contact-Phone`, `Contact-External-Id`, `Organization-Address` y
`Accept-Language`; y las del turno, `Conversation-Id`, `Turn-Id`, `Turn-Attempt` y `Context-Since` (ver «El turno»). Hoy
Muse envía `Channel: muse`, `Contact-Verification: app_connection` y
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

## Preparar y confirmar

Lo que cambia algo son las operaciones. El módulo declara cada una **una sola vez**, con una función `run` que la hace y
devuelve sus condiciones. La base la convierte en dos herramientas y añade una más para todas:

| Herramienta | Qué hace |
| --- | --- |
| `<esquema>_prepare_<nombre>` | Comprueba la petición y contesta con las condiciones exactas (`terms`) y un `proposal_id`. No cambia nada |
| `<esquema>_confirm_<nombre>` | Hace lo que se preparó. Recibe el `proposal_id`, las palabras del cliente y qué son (ver «El «sí» del cliente») |
| `<esquema>_get_pending_proposal` | Lo preparado y sin confirmar en esta conversación (`pending`) y lo último confirmado (`last_result`) |

No es lo mismo que Boksia. Allí también se prepara y se confirma, con los mismos nombres, pero no se piden las palabras del
cliente ni existe `not_accepted`, y la propuesta no dura solo un turno.

**Al preparar**, la base ejecuta `run` de verdad, se queda con las condiciones y **lo deshace**. Así las condiciones son
las reales, con todas las reglas del módulo, y no una estimación escrita aparte. La propuesta vale para el turno siguiente, y
solo para ese (ver «El turno»).

**Al confirmar**, mira las palabras del cliente y rechaza las que no son un «sí» (el orden exacto, en «El «sí» del cliente»). Si
valen, vuelve a ejecutar `run` con los argumentos guardados. Si las condiciones ya no son las que vio el cliente, deshace y
contesta `terms_changed`. Si son las mismas, guarda la operación y su resultado a la vez.

Lo que se garantiza:

- **No se hace dos veces.** Repetir la confirmación, a la vez o más tarde, da la misma respuesta durante un día y no
  vuelve a hacer nada. Pasado el día, da `proposal_not_found`, y tampoco hace nada.
- **El cliente ha podido contestar.** No se confirma en el mismo turno que preparó (`confirmation_same_turn`), y en un
  turno solo se prepara una cosa (`proposal_same_turn`).
- **Contesta a lo que acaba de ver.** Solo se confirma en el turno siguiente al que preparó. Si entre las condiciones y el
  «sí» hay otro mensaje, se prepara de nuevo.
- **Una cifra suelta no confirma nada.** Tampoco lo que el propio agente dice que es un cambio, un «sí» a otra cosa o algo que
  no está claro (`not_accepted`).
- **Hay una sola propuesta viva por cliente y conversación.** Preparar otra cosa en un turno posterior retira la
  anterior, también si se rechaza: un «sí» no puede caer en algo que el cliente ya había cambiado.
- **La propuesta es de quien la pidió:** ese teléfono, en esa conversación, con esa empresa y para esa operación.

Lo que **no** se garantiza:

- **Que el cliente dijera que sí.** Sus palabras las copia el agente, y qué son (`words_are`) lo dice él. Baja mucho el fallo,
  pero no es una garantía: si se equivoca al decirlo, o copia unas palabras que no son, la base no lo sabe.
- **Que no se reserve lo que una persona del negocio ha negado por el chat.** Si le ha dicho al cliente que algo no puede ser,
  pero en la aplicación sigue libre, el agente todavía lo reservó 2 veces de 53 al medirlo. Lo que el negocio no quiera dar
  tiene que estar cerrado en la aplicación.

### El «sí» del cliente

`<esquema>_confirm_<nombre>` tiene tres argumentos, los tres obligatorios y en este orden:

| Argumento | Qué es |
| --- | --- |
| `proposal_id` | La propuesta que se confirma |
| `customer_words` | Las palabras del cliente que dicen que sí, copiadas tal cual: su mensaje o la parte que lo dice. 500 caracteres como mucho |
| `words_are` | Qué son esas palabras, uno de los cuatro valores de abajo |

| `words_are` | Cuándo |
| --- | --- |
| `yes` | Acepta estas condiciones, y el último mensaje del agente se las enseñó y le pidió que las confirmara |
| `yes_to_something_else` | El último mensaje del agente no hizo eso: acepta otra cosa que le preguntó u ofreció |
| `change` | Da otra hora, fecha, nombre o cantidad, en cifras o en letras |
| `unclear` | Cualquier otra cosa |

Valen como un «sí» solo si `words_are` es `yes` y en `customer_words` hay alguna letra o algún emoji. No cuentan los caracteres
que no se ven, `º`, `ª`, «🔟», los relojes («🕙») ni «h», «hr», «hs» o «hrs» detrás de una cifra. Lo decide una función aparte,
`isAcceptance`:

- Pasan «sí», «ok», «👍», «❤️», «да» o «a las 11». También «diez», «10 am» y «nº 3», porque llevan letras: ahí solo queda lo
  que diga `words_are`.
- No pasan «3», «10h», «10h30», «10 hrs», «3º», «3️⃣», «🔟», «¿?» ni nada en blanco. «✓» tampoco: no es una letra ni un emoji.

Si no valen, la respuesta es `not_accepted`: no se hace nada y se borra la propuesta viva de esa conversación, aunque el
`proposal_id` viniera mal copiado. Una preparada en ese mismo turno no se borra nunca, porque el cliente todavía no la ha
visto. La frase dice qué hacer según lo que sea `words_are`: preparar lo que quiere ahora, preparar lo mismo y volver a
preguntar u ofrecer lo que sí se puede. Se puede hacer en ese mismo turno.

Las cosas se miran en este orden:

1. Si ya estaba hecha, se devuelve el resultado guardado, sin mirar las palabras.
2. Si se preparó en este mismo turno, `confirmation_same_turn`, y la propuesta sigue.
3. Si las palabras no valen, `not_accepted`.
4. Lo demás: si existe, si ha caducado, si las condiciones han cambiado, y hacerla.

Si falta un argumento, o `words_are` no es uno de sus valores, es un error de quien llama (`-32602`) y la propuesta no se toca.
`customer_words` puede llegar en blanco: no es un error, es un `not_accepted`.

Las palabras del cliente **no se guardan ni se apuntan en ningún registro**, tampoco cuando se rechazan.

### Quién puede

Solo un cliente con el **teléfono verificado**, por una clave que pueda afirmarlo y con el turno en las cabeceras. A los
demás no se les ofrecen las operaciones en `tools/list`, y si las llaman reciben `forbidden`. Por Muse, por tanto, hoy no
aparecen.

`run` recibe el teléfono entero, porque lo necesita para apuntarlo. No viene de un argumento, sino del canal. También
recibe `customer`, la referencia del cliente con ese teléfono, o `null` si es nuevo. Si hay más de una ficha con ese
número, la base contesta `customer_ambiguous` y no ejecuta nada.

### El turno

Lo pone quien llama, nunca el modelo:

| Cabecera | Qué es |
| --- | --- |
| `Conversation-Id` | La conversación. Obligatoria |
| `Turn-Id` | El turno: lo que contesta el agente a un mensaje del cliente. Obligatoria |
| `Turn-Attempt` | El intento de ese turno, desde 1. Uno mayor retira lo que prepararon los anteriores: su respuesta no llegó al cliente |
| `Context-Since` | Desde cuándo cuenta lo hablado. Una propuesta anterior ya no vale, por ejemplo porque ha contestado una persona del negocio |

**Una propuesta solo se confirma en el turno siguiente.** El primer turno distinto del que la preparó es el de la respuesta. En
cualquier otro posterior, la propuesta sin confirmar se borra al empezar, y después se contesta `proposal_not_found`.

- Un turno empieza con su primera petición: `tools/list` o una llamada a cualquiera de las herramientas de operaciones. Una
  llamada a una consulta del módulo no cuenta.
- Un reintento (`Turn-Attempt`) es el mismo turno.
- Las 2 horas de la propuesta (`expires_at`) son el máximo dentro de ese turno siguiente. Si el cliente contesta más tarde,
  `proposal_expired` o, si la limpieza de cada hora ya se la ha llevado, `proposal_not_found`.
- El resultado de lo ya confirmado no depende de los turnos: vale un día.

**Quien llama tiene que mandar el turno también en `tools/list`**, al empezar cada uno. Sin él, `tools/list` no ofrece las
operaciones, aunque llamarlas con el turno sigue funcionando. Pero entonces la base no ve un turno en el que el agente no
llame a ninguna herramienta de operaciones, y no lo cuenta: la propuesta seguiría viva un mensaje más.

**Los turnos de una conversación van de uno en uno.** Quien llama no manda nada de un turno, tampoco `tools/list`, hasta que el
anterior ha terminado, ni nada de uno anterior después de empezar el siguiente. Si no, un «sí» bueno puede quedarse en
`proposal_not_found`: no se hace nada de más, pero hay que volver a preguntar. Y si al cliente le da tiempo a escribir otra vez
antes de que se le conteste, y se quiere contestar a todo junto, es el mismo `Turn-Id` con un `Turn-Attempt` mayor.

### Las respuestas

- **Preparada:** `{proposal_id, kind, terms, terms_data?, expires_at, next}`. `next` le dice al agente qué hacer ahora: enseñar
  las condiciones enteras, en el idioma en que escribe el cliente, preguntar si las confirma y terminar el turno. Salvo si
  alguien del negocio ya le ha dicho al cliente que eso no puede ser: entonces no las enseña, se lo dice y ofrece lo que sí
  se puede. La base no comprueba nada de esto.
- **Pendiente** (`pending`, al volver a mirar la propuesta): lo mismo, con uno de dos `next`. En el turno que la preparó, el de
  arriba. En el siguiente, cuando el cliente ya ha contestado, otro que dice qué hacer según su mensaje: con un «sí» claro a
  estas condiciones, confirmar sin volver a preparar; con un dato nuevo, preparar con él; con una pregunta y ningún «sí»,
  preparar lo mismo y contestarla; si no lo quiere, nada.
- **Hecha:** `{done: true, kind, proposal_id, result}`. Solo está hecha si dice `done: true`.
- **Rechazada:** `isError: true` y `{error: {code, message, …}}`. No se ha hecho nada. Los códigos de la base son
  `proposal_not_found`, `proposal_expired`, `terms_changed`, `proposal_same_turn`, `confirmation_same_turn`, `not_accepted`,
  `customer_ambiguous`, `forbidden` y `validation_failed`. Los demás son del módulo (`slot_taken`…).
  - `proposal_not_found` tiene dos frases. Si en esa conversación hay una propuesta viva, de ese mismo teléfono, dice que
    el `proposal_id` no es el suyo y manda mirarla con `<esquema>_get_pending_proposal`: si es la que el cliente acaba de
    aceptar, se confirma en ese mismo turno, sin pedirle otro «sí». Es lo que pasa cuando el agente copia mal el
    identificador. La frase no lleva el bueno, y uno parecido nunca vale. Si no hay ninguna viva, dice que puede estar ya
    hecha y que se mire antes de volver a preparar.
- **No se sabe:** `503` con `Retry-After: 2`. Repetir la misma llamada, con el mismo turno, es seguro.

### Lo que queda escrito de un fallo

Cuando una consulta o una operación falla (no cuando se rechaza), el módulo escribe una línea en su registro, y sale con
`docker logs`: la herramienta (`tool`), la clase de error, el código de PostgreSQL con su tabla y su restricción si los hay,
y el sitio del código (`at`). El mensaje del error no se escribe, porque puede llevar datos del cliente.

### Lo que queda guardado

En `base_client_proposals`, y es de paso. Una propuesta sin confirmar se borra cuando pasa su turno de respuesta y, si no hay
más mensajes, al caducar, a las 2 horas. Al confirmarla se vacía lo que se preparó y queda el resultado durante un día. El
teléfono no se guarda: solo la huella de teléfono y conversación. Las palabras con las que aceptó, tampoco. El módulo borra lo
caducado cada hora.

## Probar las consultas y las operaciones de un módulo

`@dvi-base/module/testing/client-door` da un cliente de prueba que habla por la entrada de verdad, contra el PostgreSQL de
`npm run test:db`. La prueba del módulo no tiene que copiar las reglas de la base:

```ts
import { BASE_MIGRATIONS, testClient } from '@dvi-base/module/testing/client-door'
await migrate({ ownerUrl, runtimeRole, schema, migrations, baseMigrations: BASE_MIGRATIONS })
const client = await testClient({ door: clientDoor, schema, ownerUrl, pool, scope, phone: '+447700900123' })
const { proposal_id } = await client.call('shop_prepare_booking', { slot: '10:00' }) as { proposal_id: string }
client.nextMessage() // el cliente ha contestado: otro turno
await client.confirm('shop_confirm_booking', proposal_id) // con un «sí»
```

`confirm` pone por la prueba las palabras del cliente y qué son. Para probar otras, `call` con los tres argumentos. Lo preparado
solo se confirma en el turno siguiente. El cliente de prueba cuenta los turnos como un conector, con `tools/list` al empezar
cada uno: si hay otro `nextMessage()` en medio, la propuesta ya no vale, aunque en ese turno el agente solo consulte o no pida
nada.

Sin `phone`, pregunta como Muse: con una conexión y sin teléfono. Y si `run` falla, `call` lanza su error, que la entrada
de verdad calla.

## Las tablas de la base

Van en el esquema del módulo, con el prefijo `base_`, y llevan **su propio historial**, `base_migrations`, aparte del
del módulo. Así las migraciones de cada módulo se siguen numerando desde `0001` sin huecos.

- Las aplica el mismo `migrate`, bajo el mismo cerrojo y antes que las del módulo. Escribe una línea más:
  `{"step":"base_migrations",…}`.
- Su SQL viaja dentro de `server.cjs`.
- `/readyz` las comprueba. `/api/version` no las enumera: dice lo mismo que antes, porque lo lee el DVI.
- El rol de ejecución solo las lee, salvo `base_client_proposals`, que escribe y limpia él: es la única tabla del esquema
  en la que puede borrar. A las demás, el migrador les quita `INSERT` y `UPDATE`, y además llevan seguridad por filas con
  solo política de lectura. Esa política sigue valiendo si, al volver a una imagen anterior, su `migrate` le concede
  escribir en todas las tablas del esquema.
- Esa imagen anterior no sabe qué puede afirmar cada clave: mientras esté en marcha, cree el teléfono de cualquiera de
  ellas, como antes.
- Son aditivas. Una imagen anterior del módulo sigue lista sobre una base ya actualizada, y una versión de la base
  tolera las migraciones de la base que no conoce. Así se puede volver atrás.

## Lo que no hace todavía

- **No guarda vínculos** entre conexiones y clientes: la referencia que llega basta.
- **Muse aún no envía un teléfono verificado.** Hoy su conector solo manda `app_connection`, así que por Muse las
  consultas `customer` contestan `{"identified": false}` y las operaciones no se ofrecen. Funcionarán cuando el conector
  diga a la app el teléfono demostrado (y, para las operaciones, el turno), que es un cambio del conector, no de la base.
  Las `anyone` y las `connection` ya funcionan.
- **Una operación no recibe la conexión**, solo el teléfono: lo que se hace por aquí se encuentra después con una consulta
  `customer`.
- No admite `initialize` ni otros métodos de MCP: el contrato del conector son `tools/list` y `tools/call`.
- Ni las consultas ni las operaciones reciben `Accept-Language` ni `Channel`. Llegan al handler, pero ninguna regla las usa todavía.
- No limita las peticiones por clave: lo hace el conector.
