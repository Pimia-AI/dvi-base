# Guía del agente: del encargo a un módulo que la persona puede abrir

Eres el agente de un integrador de Pimia y te han pedido construir el módulo de una vertical. Esta guía va en orden y es pública: no necesitas ningún otro documento para llegar al final. Las reglas para escribir el módulo están en el `AGENTS.md` que trae el propio módulo.

**Tres piezas:**
- **Pimia ERP** pone la identidad, la empresa y los permisos.
- **dvi-base** (este repositorio) pone el servidor, la base de datos, el kit visual y el arranque local.
- **El taller** (`https://dvi.taskai.work`) es donde la persona ve la vertical y da los permisos. Tú le hablas por su MCP: `https://dvi-api.taskai.work/v1/mcp`.

## 1. Conéctate al taller

La persona ya ha creado la vertical en el taller. Necesitas una clave suya, que se saca en «Acceso de tu agente».

1. Si no la tienes, pídele que abra `https://dvi.taskai.work/acceso?action=issue`, cree **dos accesos** (uno para ti y otro para el verificador, que revisa tu trabajo) y pulse **Descargar** en cada uno. La clave nunca va por el chat.
2. Mueve cada fichero a su sitio sin leerlo ni imprimirlo: `mkdir -p ~/.config/dvi`, `mv <fichero descargado> ~/.config/dvi/<nombre>` y `chmod 600 ~/.config/dvi/<nombre>`. Si tu sistema no te deja leer la carpeta de descargas, pide a la persona que lo arrastre ella a esa carpeta.
3. Ponla en `DVI_TOKEN` solo en tu sesión: `export DVI_TOKEN="$(cat ~/.config/dvi/<nombre>)"`. Con Claude Code basta este `.mcp.json`, escrito tal cual, con `${DVI_TOKEN}` sin sustituir. El módulo ya lo trae:

   ```json
   { "mcpServers": { "dvi": { "type": "http", "url": "https://dvi-api.taskai.work/v1/mcp", "headers": { "Authorization": "Bearer ${DVI_TOKEN}" } } } }
   ```

   **¿Tu sesión ya estaba abierta?** El `.mcp.json` solo se carga al arrancar, y no verás las herramientas. No hace falta reiniciar: llámalas por HTTP, con la clave leída del fichero y sin imprimirla. Sirve para todas las de esta guía, cambiando `name` y `arguments`:

   ```sh
   printf 'Authorization: Bearer %s' "$(cat ~/.config/dvi/<nombre>)" | curl -s https://dvi-api.taskai.work/v1/mcp -H @- \
     -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
   ```

   La respuesta va en `result.content[0].text`.

4. Llama a `whoami`. Mira tres cosas:
   - que la vertical salga en `verticals[]`. Si no sale, dale a la persona `https://dvi.taskai.work/verticales/<clave>/conectar-agente`: elige qué clave es el agente y cuál el verificador, y pulsa «Dar acceso durante 30 días»;
   - `principal.integrator.pimia_integrator_name`: es el **nombre de integrador en Pimia**, que necesitas en el paso 2. Si es `null` y la vertical sí sale, el taller no está enlazado con Pimia: que una persona propietaria pulse «Enlazar con tu cuenta de Pimia» en Mi cuenta → Conexiones → «Tu cuenta de Pimia». Ahí mismo se ve después;
   - el aviso `no_work_environment`: es normal al empezar. Aún no hay repositorio, y **lo vinculas tú** en el paso 4, cuando la persona haya dado acceso al repositorio en el paso 3.

## 2. Crea el módulo

Hacen falta Node 24.22 o posterior y Docker.

```sh
git clone https://github.com/Pimia-AI/dvi-base && cd dvi-base
git rev-parse HEAD      # guárdalo: es el DVI_BASE_REF del paso 3
npm run new-module -- <clave del módulo> --owner <nombre de integrador en Pimia> --name "<Nombre visible>"
cd examples/<clave del módulo>
npm run up              # arranque local; al terminar dice la URL
npm run doctor
```

- La **clave del módulo** es la suya en Pimia y va en inglés (`tasks`). No tiene por qué ser la de la vertical en el taller (`tareas`). Elígela bien: no se cambia después.
- Sin `--owner`, o con otro nombre, Pimia no registrará el módulo.

Lee el `AGENTS.md` del módulo y construye el dominio. Se prueba entero en local, con un doble de Pimia.

## 3. Dale su repositorio

La carpeta del módulo es la raíz de un repositorio nuevo, en la cuenta u organización de GitHub de la persona. Acuerda con ella el nombre antes de crearlo.

1. Crea en el repositorio la variable de GitHub Actions `DVI_BASE_REF` con el commit del paso 2. Es la única que hace falta: ningún secreto.
2. Sube el módulo a `main`. Ese primer empuje ya comprueba que la imagen construye.
3. El taller tiene que poder leerlo, y eso lo da la persona. Dale este enlace y explícaselo en una frase: `https://dvi.taskai.work/cuenta/github/acceso?repository=<propietario>%2F<repositorio>`. En GitHub marca el repositorio y pulsa «Save»; al volver al taller, confirma que es suyo. **Espera a que te diga que está hecho**: es lo único de los pasos 2 a 5 que no puedes hacer tú, y sin eso el paso 4 no entra.

## 4. Vincúlalo y da de alta el módulo

Lo haces tú, con las herramientas del MCP. `<commit>` son los 40 caracteres del último commit de `main`:

```
vincular             {"vertical": "<clave de la vertical>", "entorno_tipo": "repo", "referencia": "github.com/<propietario>/<repositorio>", "detalle": "<commit>", "papel": "modulo_pimia"}
registrar_entregable {"vertical": "<clave de la vertical>", "accion": "alta", "tipo": "modulo_backend", "clave": "<clave del módulo>", "nombre": "<Nombre visible>"}
retomar              {"vertical": "<clave de la vertical>"}
```

Si `vincular` responde `409 cuenta_no_enlazada`, el taller todavía no puede leer el repositorio: falta el acceso del paso 3, no otro permiso para ti.

`retomar` te dice en `module_cycle` qué falta y a quién le toca, en orden y **hasta el final del ciclo**. Para sacar y registrar la versión (paso 5) solo cuentan `module`, `version`, `ci_image` y `module_registration`. Con una excepción: si sale `development_destination`, la vertical no está dada de alta en Pimia o su entorno no está listo, y sin eso el módulo no se registra. Dale a la persona su `person_url` y espera antes de sacar la versión. Lo demás (dirección de pruebas, entrega, ejecutor, evidencia y validación) es del paso 6 en adelante: no esperes por ello.

## 5. Saca la primera versión

```sh
git tag v1 && git push origin v1
```

GitHub construye la imagen y la registra **sola** en el taller y en Pimia, en un minuto o dos y sin clave. No registres tú la versión. En «Actions» son dos flujos seguidos: `dvi-image`, que sale con la etiqueta (`v1`), y `dvi-register`, que GitHub apunta siempre en `main`; no lo busques por la etiqueta. Compruébalo con `get_erp_module`: el módulo tiene que salir `registered`. Si no, `last_attempt.error_code` dice por qué; si no hay ningún intento, falta algo de la persona: míralo en `module_cycle`.

## 6. Instálala y que la persona la abra

1. Instala la imagen en el servidor de la persona, con una dirección `https` propia para las pruebas.
   - **Si no tiene servidor, o está vacío:** [Tu servidor desde cero](servidor-propio.md), de principio a fin. Empieza por lo que le tienes que pedir, para pedírselo todo de una vez.
   - **Si ya tiene uno preparado:** `README.md` del módulo, «Instalar una versión en el servidor». Necesita permiso para leer la imagen en el registro de GitHub.
2. Pide a la persona que ponga esa dirección en `https://dvi.taskai.work/verticales/<clave>#direccion-de-pruebas`. Tú no puedes.
3. En su panel central (`https://central.taskai.work`), que entre en la empresa de desarrollo de la vertical (allí se llama «Empresa de pruebas», y el botón es «Entrar»; si ha caducado, antes «Renovar 30 días»): se abre su panel (`https://panel.taskai.work`) y el módulo sale en el menú.
4. Monta [el ejecutor](ejecutor.md) en el servidor: a partir de ahí, cada versión que se autorice se instala sola.

A partir de aquí, cada cambio es otra etiqueta (`v2`, `v3`…).

## 7. Déjala lista para que la persona la valide

Vale para cada versión. `retomar` te dice en `module_cycle` por dónde vas.

1. **Que se autorice su entrega.** Si `module_cycle` te la pide a ti, usa `list_delivery_policies` y `authorize_delivery_by_policy`. Si se la pide a la persona, dale el `person_url` y dile que pulse «Autorizar una entrega», elija la versión y su entorno de desarrollo, escriba el motivo y pulse «Autorizar».
2. **Espera al ejecutor.** La instala en un minuto o dos. `get_module_deployments` trae el `entrega_id` en `destinations[].last_delivered`; está instalada cuando su `estado` es `ejecutada`.
3. **Pide al taller que la compruebe:**

   ```
   observe_delivery {"vertical": "<clave de la vertical>", "entrega_id": "<entrega_id>"}
   ```

   El taller entra un momento en la empresa de desarrollo, mira que el módulo esté ahí y que tu dirección de pruebas sirva justo ese commit, y lo deja registrado. Tú no necesitas ninguna clave. Guarda `vinculo_externo.ejecucion_id` y `vinculo_externo.entorno_id` de la respuesta. `version_observada` es el número de la última migración, no el de la versión: lo que tiene que coincidir es el commit.
4. **Prueba la versión y publica lo que has visto** en la dirección de pruebas, no en local:

   ```
   publicar_resultado {"vertical": "<clave de la vertical>", "evidencia": {
     "clave_operacion": "<una tuya, distinta cada vez>", "escenario": "<qué has probado>", "resultado": "ok", "nota": "<qué has visto>",
     "alcance": "remoto", "procedencia": "ejecucion", "ejecutada_en": "<fecha y hora ISO en UTC>", "rev": <definicion.rev de retomar>,
     "repo": "github.com/<propietario>/<repositorio>", "commit": "<commit de la versión>",
     "entorno_id": "<entorno_id>", "ejecucion_id": "<ejecucion_id>", "entregable_id": "<entregable_id>", "entregable_version": <versión>,
     "referencia": null, "vinculo_version": <vinculo_version de ese entorno>, "ejecutor_declarado": null, "artefacto": null, "requisitos": [], "rectifica_a": null}}
   ```

   `vinculo_version` sale en `whoami`, en `verticals[].environments[]`, junto al mismo `entorno_id`; los dos van siempre juntos.

   Si algo falla, publícalo con `"resultado": "fallo"`, corrígelo y saca otra versión.
5. **Que otro lo confirme.** El verificador, con **su** clave, repite la prueba y llama a `atestar`. Tú no puedes confirmar lo tuyo. Pásale la clave de la vertical, el `id` de tu evidencia, el commit y la dirección de pruebas. Si eres tú el verificador:
   - lee la evidencia entera con `get_evidence {"vertical": "<clave de la vertical>", "evidencia_id": "<id>"}`. Dice lo que afirma quien la publicó, no que sea cierto;
   - comprueba por tu cuenta que la dirección de pruebas sirve ese commit (`/api/version`) y que el cambio hace lo que dice. `observe_delivery` no te toca: tu clave no tiene ese permiso;
   - las pantallas dentro de Pimia las mira la persona al validar. Di en la nota que no las has visto; no es motivo para no confirmar;
   - veredicto: `confirmada` si se cumple lo importante, `parcial` si una parte importante no se cumple o no se ha podido comprobar, `rechazada` si no hace lo que dice. No se borra: si te equivocas, vuelve a llamar a `atestar` y di por qué en la nota. Cuenta el último, salvo que ya lo haya revisado una persona.
6. **La valida la persona.** `module_cycle` ya solo le pide eso: dale su `person_url` y dile qué mirar.

## Lo que es de la persona

Dale el enlace a la pantalla exacta y dile qué pulsar. Nunca le pases órdenes de terminal. Si un error trae `detalle.person_url`, o un elemento de `blockers[]` o de `module_cycle.missing[]` trae `person_url`, usa ese.

| Qué | Pantalla del taller |
| --- | --- |
| Crear la vertical | `/verticales/nueva` |
| Crear una clave (solo si no hay) | `/acceso?action=issue` |
| Conectarte a una vertical, o renovar los 30 días | `/verticales/<clave>/conectar-agente` |
| Dar acceso a un repositorio | `/cuenta/github/acceso?repository=<propietario>%2F<repositorio>` |
| Ver la vertical en Pimia y su entorno de desarrollo | `/verticales/<clave>#seccion-en-pimia` |
| Poner la dirección de pruebas | `/verticales/<clave>#direccion-de-pruebas` |
| Descargar la clave del ejecutor, o pedir otra | `/verticales/<clave>/donde-corre/ejecutor` |
| Aprobar lo que propones | `/verticales/<clave>/historial` |
| Autorizar una entrega | `/verticales/<clave>/aplicaciones` |
| Validar la versión | el `person_url` de `module_cycle` |

Algunos textos del taller nombran `dvi`, un programa de terminal. No lo necesitas: las herramientas del MCP y estos enlaces cubren todo lo de esta guía.

## Si algo falla

| Lo que ves | Qué pasa | Qué haces |
| --- | --- | --- |
| `403 fuera_de_concesion` | No estás conectado a esa vertical, o los 30 días han pasado | El enlace de `detalle.person_url` |
| `409 no_work_environment` | La vertical no tiene repositorio vinculado | Vincúlalo tú (paso 4) |
| `409 cuenta_no_enlazada` | El taller no puede leer el repositorio | El enlace de `detalle.person_url` (el del paso 3) |
| `403 fuera_de_concesion` al vincular, con la vertical en `whoami` | Ese repositorio ya es de otra vertical, o estás usando la clave del verificador | Usa tu clave y el repositorio de esta vertical; si tiene que ser ese, lo decide la persona |
| `erp_module_owner_mismatch` | El `owner` de `module.json` no es el nombre de integrador en Pimia | Corrígelo y saca otra versión |
| `module_used_by_other_vertical` | Esa clave de módulo ya la usa otra vertical tuya | Otra `key` en `module.json` y otra versión |
| La construcción de GitHub falla al momento | Falta `DVI_BASE_REF` o apunta a un commit que no existe | Revisa la variable |
| `409 delivery_policy_not_applicable` al autorizar, con `no_independent_attestation` en `reasons[]` | Las entregas solas que la persona activa en «Servidores» o al conectarte piden antes una comprobación de esa versión confirmada por otro. Las que se activan al crear la vertical, no: se comprueba ya instalada | Que la autorice ella |
| `409 transicion_invalida` al observar | La versión todavía no está instalada | Espera al ejecutor; si tarda, mira su apartado «Si algo falla» en [su guía](ejecutor.md) |
| `409 content_mismatch` al observar | En la dirección de pruebas corre otra versión, u otro módulo | `campo`, `esperado` y `observado` dicen qué; corrígelo y repite |
| `409 erp_session_refused` al observar, con `sandbox_expired` en `erp_error` | La empresa de desarrollo ha caducado: dura 30 días | Que la persona pulse «Renovar 30 días» en su panel central, y repite |
| `502 module_observation_unavailable` al observar | El módulo o la empresa de desarrollo no responden | `step` y `reason` dicen cuál y por qué. La dirección tiene que ser pública y con `https` |
