# __NAME__

Módulo de Pimia ERP creado con dvi-base (`npm run new-module -- __KEY__`). Las reglas para el agente están en
[`AGENTS.md`](AGENTS.md).

```sh
npm run up       # arranque local: PostgreSQL, migraciones, datos de ejemplo, módulo, doble de Pimia y anfitrión
npm run doctor   # diagnóstico
npm run down     # parar y borrar
npm run image    # imagen de producción
```

## El dueño del módulo: `owner` en `module.json`

`owner` es el **nombre de integrador en Pimia** de quien publica el módulo. La persona lo ve en el taller, en **Mi cuenta →
Conexiones → «Tu cuenta de Pimia» → «Nombre de integrador en Pimia»**, con el taller enlazado a la cuenta de Pimia. No es
el nombre del taller, que se puede cambiar. Se pone al crear el módulo
(`npm run new-module -- <clave> --owner <nombre de integrador>`) o se cambia aquí antes de la primera versión. El valor por
defecto, `dvi-base`, solo vale para el doble de Pimia del arranque local. Con `key`, forma la audiencia del token de módulo (`<owner>/<key>`): si `owner` no es el nombre de
integrador de la cuenta, Pimia no registra el módulo y hace falta otra versión con el `module.json` corregido.

## La imagen de producción, por CI (cuando este módulo es la raíz de su repositorio)

Una versión nace cuando marcas un commit con una etiqueta `v*` y la empujas (`git tag v5` y `git push origin v5`). Los
commits a `main` sin etiqueta solo comprueban que la imagen construye: no publican nada ni crean ninguna versión.

Con la etiqueta, `.github/workflows/dvi-image.yml` construye la imagen del commit etiquetado (target `module`,
`BUILD_REVISION` = el commit) para servidores Intel/AMD y ARM, la publica en GHCR (privada, con el `GITHUB_TOKEN` del flujo) y deja su digest como nombre de
artefacto; `.github/workflows/dvi-register.yml` la registra en el DVI como la construcción de la versión de ese commit, con la
etiqueta en su nota (docs/api.md §22 del DVI). En el servidor, `deploy/compose.server.yaml` arranca exactamente ese digest
con el ejecutor, que se monta con un guion (`docs/ejecutor.md` de dvi-base). El contenedor del módulo se llama
`<proyecto>-module-1`, y por ese nombre lo busca el ejecutor: no le pongas `container_name`.

Hace falta en el repositorio solo la variable `DVI_BASE_REF` (el commit de dvi-base, que es público y se clona sin
credencial: el de tu clon de dvi-base al crear el módulo, `git rev-parse HEAD`). `dvi-register.yml` registra **sin clave**:
pide el token OIDC de GitHub Actions (`permissions: id-token: write`) con la audiencia que dice el DVI en `GET /v1/salud`
(`ci_oidc.audience`) y el DVI deduce la vertical y el entregable del repositorio (docs/api.md §30 del DVI). Para eso tiene
que existir, en el DVI, este repositorio **vinculado a su vertical como el repositorio del módulo** y **accesible para la
App de GitHub del DVI**. Nada más: ni secretos ni variables de vertical o entregable.

Opcionales: la variable `DVI_URL` (la URL de la API del DVI terminada en `/v1`; por defecto, `https://dvi-api.taskai.work/v1`)
y `DVI_ENTREGABLE_ID`, solo si el DVI responde que el repositorio sirve a más de un entregable (`409 ci_target_ambiguous`).
Un repositorio que ya tiene el secreto `DVI_CI_TOKEN` (un principal del DVI con `leer` y `publicar` sobre la vertical)
sigue con esa vía, con las variables `DVI_VERTICAL` y `DVI_ENTREGABLE_ID`, como antes. En el servidor, la lectura del
registro es el token personal del integrador (su `docker login ghcr.io`, con caducidad; ver `docs/servidor-propio.md` de dvi-base, paso 4).

El `.env` del servidor sale de [`.env.example`](.env.example). `PIMIA_HOST_ORIGINS` es la **lista exacta** de anfitriones
que pueden embeber las pantallas, separados por comas: el panel de Pimia del entorno y, cuando exista, la app de tu
producto (`https://<producto>`). Al cambiarla, recrea el contenedor del módulo y comprueba la cabecera de una pantalla
con un GET: `curl -s -o /dev/null -D - https://<origen del módulo>/app/<pantalla>`. Su `Content-Security-Policy` dice
`frame-ancestors` con esos orígenes. Con `curl -I` no se ve: las pantallas solo admiten GET y a un HEAD responden `405`
con las cabeceras de la API (`frame-ancestors 'none'`).

La CI mete el módulo en `__DIR__` sobre dvi-base recién clonado, cuyo `package-lock.json` no lo conoce. El `Dockerfile` lo
añade antes de `npm ci` con `packages/module/bin/module-lock.mjs`; por eso el primer push a `main` de un módulo recién
creado construye sin tocar nada. Sus reglas: nada de lo que la base fija cambia ni se sombrea con otra copia (ningún
`@dvi-base/*` ni otra versión de un paquete de la base debajo del módulo); toda dependencia nueva viene del registro
público de npm (`https://registry.npmjs.org/`) con su `integrity`, sin `file:`, git, otros hosts ni carpetas enlazadas; y
la salida lista todas las entradas nuevas del lock. Si `DVI_BASE_REF` apunta a un commit de
dvi-base sin ese fichero, la construcción falla: usa uno más reciente.

## Instalar una versión en el servidor, y volver a la anterior

Lo normal es tener **dos instalaciones** en el servidor, cada una con su dirección, su carpeta (`/opt/<proyecto>`) y su base
de datos: la de **pruebas**, que es la que se declara en el taller y ve tu empresa de desarrollo, y la de los
**clientes**. La dirección de los clientes se elige en el panel central al publicar. No pases datos de clientes a la de
pruebas.

¿El servidor está vacío? Prepáralo antes con
[Tu servidor desde cero](https://github.com/Pimia-AI/dvi-base/blob/main/docs/servidor-propio.md): Docker, cortafuegos,
dirección `https` y el permiso para descargar la imagen.

En cada carpeta van `compose.yaml` (`deploy/compose.server.yaml`), `postgres-init.sh`
(`packages/module/assets/postgres-init.sh` de dvi-base), `.env` e `install.sh` (`deploy/install.sh`):

```sh
docker pull ghcr.io/<propietario>/<repositorio>:v5
bash /opt/<proyecto>/install.sh ghcr.io/<propietario>/<repositorio>:v5
```

Copia la base de datos en `backups/`, aplica las migraciones, arranca y espera a que responda esa versión. Si no arranca,
vuelve solo a la anterior. Para volver después, la misma orden con la imagen anterior: los datos se quedan.

1. Instala la versión en la de pruebas y mírala en tu empresa de desarrollo.
2. Instala **la misma imagen** en la de los clientes. Desde ese momento usan el código nuevo.
3. Publícala en el panel central: es lo que les lleva el menú y las pantallas nuevas, sin que tengan que aceptar nada. Hazlo
   aunque no traiga pantallas: si añade un permiso en `scopes`, hasta que la publiques lo que lo use les dice «Esta parte
   todavía no está disponible». Con la vertical en producción, Pimia comprueba que esa versión es la que corre en la
   dirección de los clientes, y si no, no publica.

Al volver atrás cambia el código, no lo publicado. Si ya habías publicado la versión nueva y traía pantallas, siguen en el
menú y no abren hasta que instales y publiques otra versión.

**Cuándo se puede volver.** Si las migraciones nuevas solo añaden y llevan la marca `-- dvi:additive` (`AGENTS.md` §3). Si no,
`install.sh` lo dice antes de tocar nada y no instala. Con `--no-way-back` la acepta: para el módulo mientras hace la copia, y
de esa versión solo se vuelve con `--restore <copia>`, que pierde lo apuntado después. Las copias llevan los datos de tus
clientes y no se borran solas: guárdalas o bórralas tú.

## La carpeta `.dvi/`

Solo se versiona `.dvi/documentos.yml`, la convención con la que el taller lee los documentos de la vertical (entrevistas,
requisitos…). La plantilla trae un ejemplo válido, con la forma explicada en sus comentarios: adáptalo a tus carpetas.
`ficheros` es **un** patrón entre comillas (`ficheros: "*.md"`); con una lista (`["*.md"]`) el taller da error y no lee
ninguno de los documentos declarados. Lo que no avisa es `excluir`: lleva nombres exactos, y un patrón no excluye nada. Lo
demás de `.dvi/` es local y git lo ignora: ahí guarda `npm run up` las contraseñas de `.dvi/local.env`.

## La clave de la entrada de clientes, en el servidor

Si el módulo declara consultas para clientes (`src/server/client-queries.ts`), sirve `POST /mcp`, que necesita una
clave por empresa y conector. La crea el operador del servidor, con el rol propietario, que solo lleva el servicio
`migrate`:

```sh
export DVI_IMAGE=$(docker inspect --format '{{.Config.Image}}' <proyecto>-module-1)   # la imagen que está en marcha
docker compose -p <proyecto> --project-directory /opt/<proyecto> run --rm migrate node server.cjs client-key create --tenant <instancia> --company <empresa> --caller muse
```

La línea JSON trae la clave (`key`): se enseña esa vez y no más. Se entrega al conector por un canal seguro. Con
`--verifies phone`, la entrada cree a ese conector cuando dice que un teléfono está verificado: solo para el que lo
comprueba de verdad, como el que recibe el WhatsApp del cliente. Para retirarla, `client-key list` (da el `id`) y `client-key revoke --id <id>`. `migrate` crea antes las tablas de la base
(`base_migrations`, `base_client_keys`), con su propio historial.

## Licencia de tu módulo

El código que escribas para este módulo es tuyo y lo licencias como quieras: pon tu propio `LICENSE` en la raíz del repositorio de la vertical (el campo `license` de `package.json` apunta a él). Las partes que procedan de dvi-base (los paquetes `@dvi-base/*` y lo que copies de la base) siguen bajo la Licencia del Ecosistema Pimia (cláusula 4).
