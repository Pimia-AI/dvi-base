# Reglas para el agente que trabaja en el módulo «__NAME__»

Este módulo es una vertical sobre **Pimia ERP**, hecha con **dvi-base**. Pimia ERP da la identidad, la sesión, la
empresa y los permisos; la base da el servidor, la sesión contra Pimia, la base de datos, las migraciones, la entrada
de clientes, el kit de interfaz y el arranque local. **Tú escribes solo el dominio**: sus tablas, sus rutas, sus
pantallas y lo que pueden preguntar y hacer sus clientes.

## 1. Qué es tuyo y qué no tocas

| Carpeta o fichero | De quién | Qué va ahí |
| --- | --- | --- |
| `module.json` | tuyo | Dueño (`owner`, el nombre de integrador en Pimia: ver el README), clave (`key`, la que lleva el plan en Pimia), nombre, esquema y pantallas del módulo |
| `migrations/0001_nombre.sql`… | tuyo | Las tablas del dominio, en orden y sin huecos. Una migración aplicada **no se edita nunca**: se añade otra |
| `seeds/0001_nombre.sql`… | tuyo | Datos de ejemplo para el arranque local (instancia `demo`, empresas 1, 2 y 3 del doble). Nunca llegan a producción |
| `src/server/api.ts` y lo que importe | tuyo | La tabla de rutas (`/api/…`) y sus handlers |
| `src/server/client-queries.ts` | tuyo | Lo que los clientes del negocio pueden preguntar y hacer hablando con un agente (`POST /mcp`, §4) |
| `src/ui/` | tuyo | Las pantallas, en `/app/…`, hechas con `@dvi-base/kit` |
| `tests/` | tuyo | Las pruebas del dominio |
| `.dvi/documentos.yml` | tuyo | Qué documentos de la vertical lee el taller. Trae un ejemplo válido; su forma, en sus comentarios |
| `src/server/main.ts`, `Dockerfile`, `compose.yaml`, `deploy/`, `.mcp.json` | de la plantilla | No los cambies salvo que haga falta y lo sepa la persona que te dirige |
| `@dvi-base/module`, `@dvi-base/kit`, `@dvi-base/pimia-double`, `@dvi-base/dev-host` | **de la base** | **No se tocan.** Si algo falta en la base, se pide (no se copia ni se parchea aquí) |

## 2. Órdenes

Estas órdenes funcionan con el módulo dentro de una copia de dvi-base (`examples/__KEY__`). En su propio repositorio no, porque buscan los paquetes de la base: ahí se comprueba y se ve con las órdenes del kit del integrador, que están en las guías `pimia-module` y `pimia-screens`.

Desde esta carpeta (solo hacen falta Node 24 y Docker; sin preguntas y con una línea JSON por paso):

| Orden | Qué hace |
| --- | --- |
| `npm run up` | PostgreSQL, migraciones y datos de ejemplo, el módulo, el doble de Pimia y el anfitrión de desarrollo. Al terminar dice las URL: abre la del anfitrión (`http://127.0.0.1:7161/m/__KEY__/…`) |
| `npm run doctor` | Comprueba configuración, servicios, migraciones, Pimia (doble) y pantallas. Si algo falla, lo dice y sale con 1 |
| `npm run down` | Lo para y lo borra (los datos locales van en memoria: cada `up` empieza de cero) |
| `npm run image` | La imagen de producción (etapa `module`) con el commit, y su prueba de humo |
| `npm test` | Las pruebas de `tests/` |

Solo un módulo arrancado a la vez: todos usan los puertos 7160 a 7163.

Las claves de la entrada de clientes las gestiona el operador, con el rol propietario, que solo lleva el servicio
`migrate` (en local, con `npm run up` en marcha y desde esta carpeta):

| Orden | Qué hace |
| --- | --- |
| `docker compose --env-file .dvi/local.env run --rm migrate node server.cjs client-key create --tenant demo --company 1 --caller muse` | Una clave para esa empresa y ese conector. Sale una vez en la línea JSON (`key`); en la base solo queda su huella |
| `… client-key create … --caller whatsapp --verifies phone` | Lo mismo, y además la entrada le cree cuando dice que un teléfono está verificado. Solo para el conector que lo comprueba |
| `… client-key list` | Las claves que hay: `id`, instancia, empresa, quién llama, si puede afirmar teléfonos y alta (nunca la clave) |
| `… client-key revoke --id <id>` | La retira: desde ese momento, `401` |

En el servidor es lo mismo con `docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key …`
y `DVI_IMAGE` con la imagen en marcha. No le pongas `DATABASE_OWNER_URL` al servicio `module`: es el que atiende peticiones.
La clave se entrega a quien configura el conector, por un canal seguro, y no se guarda en
git ni en ningún otro sitio.

## 3. Reglas del dominio (las comprueba la base o las pruebas)

1. **Cada consulta va acotada por instancia y empresa.** Toda tabla lleva `tenant_id` y `company_id` delante en la clave
   primaria y todo `WHERE` los filtra con `scopeOf(session)`. Sin excepciones: es lo que impide que una empresa vea los
   datos de otra.
2. **Quien decide los permisos es Pimia.** El módulo no tiene usuarios ni login; usa `withModule(request, deps, …, { scope })`
   en cada handler, con un permiso declarado en `scopes` de `module.json`, y nunca da más de lo que el token de módulo
   ya daba. El token no se reenvía a ninguna API. `created_by` es el id de usuario de Pimia.
3. **Alta idempotente:** el id (UUID) lo elige la pantalla; repetir la misma alta devuelve la misma fila y otra distinta
   con ese id es `Conflict` (409). **Edición con `version`:** si no casa, `Conflict`.
4. **Migraciones:** `migrations/0001_nombre.sql`, sin `BEGIN`/`COMMIT` (la transacción la abre el migrador), sin
   `DELETE` para el rol de ejecución (solo tiene `SELECT, INSERT, UPDATE`). Las tablas van al esquema del módulo.
   **Si solo añade, márcala:** `-- dvi:additive`, sola en una línea antes de la primera sentencia. Con la marca, si la versión
   sale mal se puede volver a la imagen anterior sin perder datos; sin ella, la anterior no arranca. Solo añadir es crear
   tablas, columnas que admiten vacío o traen valor por defecto, e índices que no sean únicos en tablas que ya existían.
   Borrar, renombrar, cambiar un tipo o rellenar lo que había no lo es, y con la marca el módulo no arranca y dice qué
   sobra. La marca es una promesa: antes de publicar, pasa las pruebas de la versión anterior sobre las tablas nuevas. Para
   quitar una columna, primero una versión que ya no la use y, más adelante, otra que la borre.
5. **Pantallas:** solo con `@dvi-base/kit` y dentro de `<ModuleApp>`; sin colores literales (solo tokens); sin login;
   el token vive en memoria. Se abren dentro del panel de Pimia (contrato embebido); sueltas piden abrirlas desde el
   programa. El cliente compra un solo programa, el del integrador. En las pantallas no escribas Pimia, permisos,
   licencias ni quién paga; tampoco que eso es un módulo o una instancia.
6. **Errores** con su código: `ModuleHttpError(422, 'validation', mensaje, errores por campo)`, `404 not_found`,
   `Conflict` (409). Los mensajes, en español y diciendo qué hacer. Al guardar, la pantalla los enseña tal cual: sigue
   también aquí la regla 5.
7. **Idioma:** el código en inglés (ficheros, variables, tablas, columnas, claves JSON, rutas); lo que lee una persona
   en español (comentarios, textos de pantalla, mensajes, commits).
8. **Nada de secretos en git.** Las contraseñas locales están en `.dvi/local.env` (ignorado); el token del DVI, en la
   variable de entorno `DVI_TOKEN`.

## 4. Cómo se añade…

- **Una tabla:** `migrations/000N_nombre.sql` con `tenant_id`, `company_id`, `id uuid`, `created_by`, `version`, sus
  `CHECK` y la clave primaria `(tenant_id, company_id, id)`, y con la marca `-- dvi:additive`. `npm run up` la aplica; `npm run doctor` comprueba que
  `/api/version` la lista.
- **Una ruta:** en `routes` de `src/server/api.ts` (`/api/<algo>`, segmentos variables `:id`) y su handler en
  `handlers` con el mismo nombre y un método por cada uno declarado. Si falta o sobra uno, el módulo no arranca.
- **Una pantalla:** en `module.json` (`ui.screens`, ruta bajo `/app/`) y en `src/ui/screens.tsx`, con el kit. El
  anfitrión la pone en el menú.
- **Una consulta para clientes:** en `queries` de `src/server/client-queries.ts`. Un cliente pregunta a su asistente
  (hoy, Muse) y el conector de ese asistente la pasa a `POST /mcp`. La base comprueba la clave de la empresa, decide quién
  pregunta y hace cumplir para quién es cada consulta. Contrato completo: `docs/entrada-de-clientes.md` de dvi-base.

  Cada consulta lleva:
  - `name`: empieza por el esquema del módulo y `_` (`__SCHEMA___…`), con 48 caracteres como mucho. Si no, el módulo no
    arranca.
  - `description`: la lee el asistente para decidir cuándo usarla. Va en inglés, como lo demás que lee el modelo, y con
    1.000 caracteres como mucho.
  - `properties`: sus argumentos, solo de texto (`{ type: 'string', description, maxLength? }`), y `required`.
  - `audience`: para quién es. La base lo hace cumplir antes de ejecutarla:
    - `anyone`: lo que no es personal. Recibe `{ db, scope, args }` y nada de quien pregunta.
    - `connection`: lo que haya hecho esa conexión. Recibe además `connection`, la referencia opaca de la conexión,
      y nunca la del cliente. La conexión llega con `app_connection` y también con un teléfono verificado.
    - `customer`: lo que el negocio tenía apuntado de ese cliente. Recibe además `customer`, la referencia del cliente
      identificado, y nunca la de la conexión.
  - `run`: lee y devuelve un objeto JSON, de unos 30 KB como mucho (el mensaje lleva la respuesta dos veces y su tope son
    64 KB). Corre en una transacción de solo lectura y **filtra siempre por `scope.tenantId` y `scope.companyId`**: el
    ámbito es el de la clave.

  Si falta la identidad que pide la consulta, la base contesta `{"identified": false}` sin ejecutarla.

  **Cuidado con `anyone` y `connection`: también reciben `db`, y ahí quien pregunta es cualquiera.** Si olvidas el
  filtro de empresa, o buscas por un nombre o un teléfono que llegan en los argumentos, enseñarás datos de otros. Una
  `connection` solo enseña lo que haya hecho esa conexión, filtrado por su referencia; lo que el negocio tiene apuntado
  de un cliente solo va en una `customer`, con la referencia que da la base.

  Las consultas `customer` necesitan `customerCandidates`, que devuelve los clientes que podrían tener ese teléfono,
  con su referencia y el teléfono tal como lo apuntó el negocio. Recibe solo las seis últimas cifras. La base compara el número entero, con su prefijo, y
  exige un solo cliente. Un teléfono guardado sin prefijo internacional no identifica a nadie.

  **Guarda los teléfonos con su prefijo, y no adivines el país.** La pantalla se lo pide a quien apunta el teléfono, y
  `normalizePhone` (de `@dvi-base/module`) lo deja en su forma internacional o dice que falta algo. No completes el
  prefijo por tu cuenta en `customerCandidates`: enseñarías a uno los datos de otro.

  Un nombre, un teléfono o un código que lleguen en los argumentos nunca identifican a nadie: no declares argumentos
  para eso. Una consulta `anyone` no devuelve nada personal.

  ```ts
  export const clientDoor: ClientDoor = {
    queries: [
      { name: `${manifest.schema}_my_orders`, audience: 'customer', description: 'The orders the business has on record for this customer.',
        run: async ({ db, scope, customer }) => ({ orders: (await db.query(
          'SELECT number, status FROM orders WHERE tenant_id = $1 AND company_id = $2 AND customer_ref = $3 ORDER BY number DESC LIMIT 20',
          [scope.tenantId, scope.companyId, customer])).rows }) },
    ],
    // Acotar por las últimas cifras; la comparación exacta la hace la base.
    customerCandidates: async ({ db, scope, lastDigits }) => (await db.query(
      "SELECT ref, phone FROM customers WHERE tenant_id = $1 AND company_id = $2 AND regexp_replace(phone, '[^0-9]', '', 'g') LIKE '%' || $3",
      [scope.tenantId, scope.companyId, lastDigits])).rows,
  }
  ```

  La consulta de ejemplo de la plantilla (`__SCHEMA___status`) no dice nada del negocio: cámbiala por las tuyas. Sin
  consultas ni operaciones, `/mcp` no existe. Las tablas `base_…` y su historial `base_migrations` son de la base: no las toques
  ni pongas ese prefijo a las tuyas.

- **Una operación para clientes** (reservar, pedir, anular…): en `operations` del mismo `clientDoor`. Escribes **una sola
  función**, `run`, que hace la operación y devuelve sus condiciones. La base la publica en dos pasos,
  `__SCHEMA___prepare_<nombre>` y `__SCHEMA___confirm_<nombre>`: al preparar la ejecuta y la deshace, para enseñar al
  cliente las condiciones exactas; al confirmar la repite, y solo la guarda si siguen siendo las mismas. Se confirma en el
  turno siguiente, y con las palabras con las que el cliente dice que sí. No escribas tú las propuestas, la comprobación de esas
  palabras, las repeticiones ni la caducidad.

  ```ts
  operations: [{
    name: 'booking', // sin el esquema delante
    description: 'Prepares a booking for this customer. `slot` comes from __SCHEMA___free_slots.',
    properties: { slot: { type: 'string', description: 'The slot, as given.' } }, required: ['slot'],
    run: async ({ db, scope, args, phone }) => {
      const { rowCount } = await db.query('INSERT INTO bookings (tenant_id, company_id, slot, phone) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [scope.tenantId, scope.companyId, args.slot, phone])
      if (!rowCount) throw new OperationRefused('slot_taken', 'That slot is no longer free: offer another one.')
      return { terms: `Reserva para el ${args.slot}.`, result: { slot: args.slot } }
    },
  }]
  ```

  - `description` es más corta que la de una consulta: hoy, 614 caracteres como mucho. Los agentes solo leen 1.024, y la
    base añade detrás las reglas de los dos pasos: no las repitas. Si te pasas, el módulo no arranca y dice el tope.
  - `terms` lleva **todo** lo que el cliente acepta (qué, cuándo, a nombre de quién, precio), y solo eso. No pongas un id
    ni la hora de ahora: cambiarían entre los dos pasos y nunca se podría confirmar.
  - `run` se ejecuta dos veces. No hagas nada fuera de `db`: ni correos ni llamadas a otros servicios. Tampoco `BEGIN` ni
    `COMMIT`.
  - Una consulta previa no impide dos reservas en el mismo hueco, porque dos clientes pueden confirmar a la vez. Lo impide un
    índice único de la tabla o, si no basta (cantidades, horas que se pisan), un cerrojo (`pg_advisory_xact_lock`) por cosa
    que se reserva antes de mirar. Si son varias, tómalos siempre en el mismo orden.
  - Si no se puede hacer, `throw new OperationRefused('codigo_en_ingles', 'Qué pasa y qué hacer, en inglés.')`. Cualquier
    otro error es un fallo del módulo: el cliente no verá el motivo, y en `docker logs` queda dónde falló.
  - Si pides una fecha, pide también el día de la semana y recházala si no casan: un modelo a veces la calcula mal, y el
    cliente puede decir que sí sin fijarse.
  - `phone` es el teléfono verificado, del canal. No declares un argumento para el teléfono. `customer` es la referencia del
    cliente que ya lo tiene, o `null`.
  - `destructive: true` si quita o sustituye algo que ya existía.

  Solo se ofrecen a quien llega con el teléfono verificado, como por WhatsApp. **Pruébalas** con el cliente de prueba de
  `@dvi-base/module/testing/client-door`, que habla por la entrada de verdad: `call`, `nextMessage` cuando el cliente
  contesta y `confirm` con su «sí» (`docs/entrada-de-clientes.md`).

## 5. El DVI

`.mcp.json` conecta con el MCP del DVI (`https://dvi-api.taskai.work/v1/mcp`) con `Authorization: Bearer ${DVI_TOKEN}`.
Ahí se acuerdan requisitos y se registran entregas y evidencias. Cómo conectarte, vincular el repositorio y sacar la primera
versión, paso a paso: [`docs/guia-del-agente.md` de dvi-base](https://github.com/Pimia-AI/dvi-base/blob/main/docs/guia-del-agente.md).

**Probarlo en Pimia de verdad.** Pimia ERP emite el token de módulo, así que el módulo se abre en la empresa de desarrollo de la
vertical, dentro del panel. Hacen falta tres cosas: una versión registrada (se registra sola al empujar la etiqueta `v*`), esa
versión instalada en el servidor y su dirección puesta en el taller, en «Dirección de pruebas de tu módulo». En local, el doble de
Pimia emite un token igual.

## 6. Lo que la base todavía no da

- Leer datos de Pimia desde el backend del módulo (`needs_from_pimia`).
- El teléfono verificado por Muse. Hoy su conector solo envía la conexión (`app_connection`), así que por Muse las
  consultas `customer` contestan `{"identified": false}` y las operaciones no se ofrecen. Las `anyone` y las `connection`
  ya funcionan.

Si el dominio lo necesita, se pide a quien mantiene la base.
