# dvi-base

Base mínima de un **módulo de Pimia ERP**. Da a cualquier vertical de negocio lo común:
- el runtime (servidor Node);
- la sesión contra Pimia ERP, con el token de módulo firmado;
- la persistencia en PostgreSQL, con migraciones con historial;
- la entrada de clientes (`POST /mcp`), para que los clientes del negocio pregunten y hagan cosas hablando con un agente;
- el kit visual;
- el arranque local con un doble de Pimia;
- la plantilla de un módulo nuevo.

Así, quien construye la vertical (el integrador y su agente) escribe solo el dominio.

**Si eres integrador y tienes un Mac, [`integrator-kit`](integrator-kit/README.md) lo prepara todo:** Devia, el programa con el que le encargas el trabajo a tu agente, conectada al taller, y el módulo de tu vertical.

**Si eres el agente de un integrador y te han pedido un módulo, empieza por [`docs/guia-del-agente.md`](docs/guia-del-agente.md).** Las reglas para quien trabaja en la base están en [`AGENTS.md`](AGENTS.md). El contrato entre el módulo, Pimia ERP y el panel que lo embebe está en [`docs/contrato-embebido.md`](docs/contrato-embebido.md), y el de la entrada de clientes, en [`docs/entrada-de-clientes.md`](docs/entrada-de-clientes.md).

## Arranque rápido

Solo hacen falta Node 24 y Docker. Desde la raíz, sin instalar nada:

```sh
npm run up       # el módulo de ejemplo (notas) con PostgreSQL, el doble de Pimia y el anfitrión de desarrollo
npm run doctor   # diagnóstico
npm run down     # parar y borrar
```

Al terminar, `npm run up` dice la URL del anfitrión (`http://127.0.0.1:7161/m/dvi-base-notes/notes`).

Para trabajar en la base: `npm install`, `npm test` (pruebas unitarias), `npm run test:db` (con un PostgreSQL efímero en Docker) y
`npm run test:new-module` (un módulo nuevo desde la plantilla, montado como lo monta su CI, instala y construye; con
`DVI_CHECK_IMAGE=1`, también su imagen). La CI de la base (`.github/workflows/ci.yml`) las ejecuta todas.

## Una vertical de módulo, paso a paso

1. **Crear el módulo** desde la plantilla: `npm run new-module -- <clave> --owner <nombre de integrador en Pimia> --name "Nombre visible"`. El nombre de integrador lo ve la persona en el taller, en Mi cuenta → Conexiones → «Tu cuenta de Pimia». Queda en `examples/<clave>`, con:
   - `module.json`: dueño, clave, esquema y ámbitos;
   - `migrations/` y `seeds/`;
   - las pantallas, en `src/ui`;
   - las rutas del servidor, en `src/server`;
   - las consultas para los clientes del negocio, en `src/server/client-queries.ts`, con una de ejemplo que no dice nada del negocio;
   - un `compose.yaml` para el arranque local;
   - un `AGENTS.md` para el agente que lo construye.
2. **Construir el dominio** en el módulo: tablas en `migrations/` (nombres `0001_nombre.sql`), rutas y pantallas con el kit. Se prueba en local contra el doble de Pimia (`npm run up` desde la carpeta del módulo).
3. **Darle su repositorio.** La raíz del módulo es la raíz del repositorio de la vertical: `module.json` y `migrations/` en la raíz, donde los lee el panel de verticales del integrador. Con la variable `DVI_BASE_REF` puesta (el commit de tu clon de dvi-base), el primer push a `main` ya construye: la CI mete el módulo sobre dvi-base y su `Dockerfile` lo añade al `package-lock.json` de la base sin mover nada de lo que esta fija.
   En `.dvi/` solo se versiona `.dvi/documentos.yml` (la convención de documentos del taller; la plantilla trae un ejemplo válido); lo demás, como `.dvi/local.env`, es local.
4. **Crear una versión con una etiqueta de Git.** Las versiones las define el integrador: cuando el trabajo está listo para entregarse, marca el commit con una etiqueta `v*` y la empuja:

   ```sh
   git tag v5
   git push origin v5
   ```

   Los commits a `main` sin etiqueta no crean nada en el panel de verticales: solo se comprueba que la imagen construye. Al empujar la etiqueta, la plantilla hace dos cosas con sus dos flujos de GitHub Actions:
   - `.github/workflows/dvi-image.yml` construye la imagen de producción del commit etiquetado (target `module`, con `BUILD_REVISION` igual al commit) sobre esta base en el commit fijado, la publica en GHCR como paquete privado del repositorio y deja su digest;
   - `.github/workflows/dvi-register.yml` la registra como la construcción de la versión de ese commit, con la etiqueta en su nota («versión 5 · v5»). Lo hace **sin clave**: se identifica ante el panel de verticales con el token OIDC de GitHub Actions, y el panel deduce la vertical y el entregable del repositorio. Para que funcione solo tiene que existir el repositorio **vinculado a su vertical en el panel como el repositorio del módulo** y **accesible para la App de GitHub del panel**: ni secretos ni variables de vertical o entregable.

   Cada versión es una imagen fija: un commit, un digest.
5. **Desplegar por digest** en el servidor del integrador: `deploy/compose.server.yaml` arranca exactamente la imagen `<repositorio>@sha256:…` que le indica [el ejecutor](docs/ejecutor.md), con la credencial de lectura del registro del propio integrador. El mismo digest en desarrollo, piloto y producción.

## La entrada de clientes

Un cliente del negocio pregunta a su asistente (hoy, Muse) y el conector de ese asistente pasa la pregunta al módulo por `POST /mcp`. La base pone la entrada: comprueba la clave de la empresa, decide quién pregunta y hace cumplir para quién es cada consulta. El módulo solo declara sus consultas. Contrato completo: [`docs/entrada-de-clientes.md`](docs/entrada-de-clientes.md).

**Añadir una consulta.** En `src/server/client-queries.ts` del módulo, una entrada más en `queries`:
- un nombre que empieza por el esquema del módulo y un guion bajo (`notes_open_requests`);
- una descripción para el asistente;
- sus argumentos de texto;
- para quién es (`audience`): `anyone`, `connection` o `customer`;
- y `run`, que lee la base acotando por el `scope` que recibe.

Las consultas `customer` necesitan además `customerCandidates`, que dice cómo encontrar los clientes candidatos por teléfono; la comparación exacta la hace la base. Ejemplo y reglas: `template/AGENTS.md` §4.

**Añadir una operación**, algo que el cliente puede hacer, como reservar. Una entrada en `operations`, con una sola función `run` que la hace y devuelve sus condiciones. La base la publica en dos pasos: preparar enseña al cliente las condiciones exactas sin cambiar nada, y confirmar la hace una sola vez, en el mensaje siguiente del cliente y con las palabras con las que dice que sí, y solo si no han cambiado. Se ofrece a quien llega con el teléfono verificado, como por WhatsApp.

**Crear la clave en el servidor**, una por conector, con el rol propietario, que solo lleva el servicio `migrate`:

```sh
export DVI_IMAGE=$(docker inspect --format '{{.Config.Image}}' <proyecto>-module-1)   # la imagen que está en marcha
docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key create --tenant <instancia> --company <empresa> --caller muse
```

La orden escribe una línea JSON con la clave. Se enseña esa vez y no más: se entrega al conector por un canal seguro, y en la base solo queda su huella. Para retirarla se usan `client-key list`, que da el `id`, y `client-key revoke --id <id>`. Desde ese momento, la entrada contesta `401`. Con `--verifies phone`, además, la entrada cree a ese conector cuando dice que un teléfono está verificado: solo para el que lo comprueba de verdad. En local es lo mismo, desde la carpeta del módulo arrancado: `docker compose --env-file .dvi/local.env run --rm migrate node server.cjs client-key create --tenant demo --company 1 --caller muse`.

## Instalar y volver atrás

Un servidor vacío se prepara con [`docs/servidor-propio.md`](docs/servidor-propio.md). `template/deploy/install.sh` instala una imagen del módulo en el servidor con copia de la base de datos, comprobación y vuelta automática a la anterior. Se puede volver a la imagen anterior sin perder datos si las migraciones nuevas solo añaden y llevan la marca `-- dvi:additive`; si no, el guion lo avisa antes de tocar nada. La tolerancia va dentro de la imagen a la que se vuelve: vale desde la primera versión hecha con esta base. Cómo se usa, con una instalación de pruebas y otra para los clientes: `template/README.md`; las reglas de las migraciones, `template/AGENTS.md` §3.

Un módulo creado antes copia `template/deploy/install.sh` a su `deploy/` y apunta su `DVI_BASE_REF` a esta base o a una más nueva. Para que sus versiones salgan también para servidores ARM, copia además `template/Dockerfile` (con su carpeta y su paquete en lugar de `__DIR__` y `__PACKAGE__`) y `template/.github/workflows/dvi-image.yml`.

## Qué hay aquí

| Carpeta | Qué hay |
| --- | --- |
| `packages/module` | El runtime de un módulo: servidor, sesión contra Pimia ERP, almacén, migraciones, entrada de clientes, diagnóstico, órdenes `dvi-module` y `new-module` |
| `packages/kit` | El kit de interfaz: tokens, componentes y conexión con el panel (contrato embebido) |
| `packages/pimia-double` | El doble de Pimia ERP para pruebas y desarrollo |
| `packages/dev-host` | El anfitrión de desarrollo: hace en local el papel del panel de Pimia |
| `template/` | La plantilla de un módulo nuevo, con su CI y su compose de servidor |
| `examples/notes` | El módulo de ejemplo (dominio neutro) |
| `docs/` | La guía del agente, el contrato embebido, el de la entrada de clientes, las gramáticas compartidas con Pimia ERP (`docs/contrato/`) y las evidencias técnicas |

## Licencia

La base es de **código visible** bajo la [Licencia del Ecosistema Pimia](LICENSE): se puede leer, clonar, ejecutar y modificar para crear, probar, desplegar y operar verticales que funcionen con el ecosistema Pimia, para uso propio o para clientes. No es de código abierto: usarla fuera del ecosistema, para competir con él o redistribuirla por separado requiere permiso. El código propio de cada vertical es de quien lo escribe (cláusula 4).
