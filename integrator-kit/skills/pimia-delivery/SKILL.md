---
name: pimia-delivery
description: "Úsala cuando pidan publicar, sacar o instalar una versión, pregunten por dónde va, o digan «ponlo en marcha», «que lo vean los clientes», «ya lo fusioné y no sale» o «el módulo no abre en Pimia»; también para preparar el servidor o el ejecutor y para volver a la versión anterior."
---

# Llevar una versión hasta que la persona la valide

Un encargo de programar acaba en el PR: no sigas con esto si no te lo han pedido. Un encargo de entrega no cambia código: ni commit ni ficheros de PR; contesta con dónde está la versión y qué toca ahora. Donde esta guía dice «en un PR», es otro encargo: di qué hay que pedir y para.

Los pasos completos están en `__KIT__/base-check/docs`: `guia-del-agente.md`, `servidor-propio.md` y `ejecutor.md`. De la primera te tocan el 6 y el 7: del 1 al 4 ya están hechos, y la etiqueta del 5 aquí la saca el flujo `version` de Devia, no tú. Si esta guía y esa copia no dicen lo mismo, manda la copia. Si falta alguno de los tres, tu base es anterior: léelo en `https://github.com/Pimia-AI/dvi-base`.

## 1. Averigua por dónde va

Las herramientas del taller ya están conectadas como `dvi`. No busques ni pidas la clave. Si no aparecen, dilo y para: la persona tiene que repetir el instalador del kit con un acceso nuevo.

1. `whoami`: tu vertical es la que tiene este repositorio en `verticals[].work_environments`. Su `clave` va en todo lo demás.
2. ¿El cambio va ya en una versión? El taller no sabe nada de un PR fusionado sin versión, así que míralo en git:

   ```sh
   gh pr view <número> --json state,mergeCommit -q '.state + " " + (.mergeCommit.oid // "")'
   git fetch -q --tags origin
   git tag --list 'v*' --contains <commit fusionado>   # vacío: todavía no va en ninguna
   ```

3. `retomar` con la vertical. `module_cycle.missing[]` viene en orden: atiende al primero. `text` dice qué hacer en tu caso y manda sobre la tabla de abajo; `waiting_on`, a quién le toca; `person_url` es el enlace para la persona.
4. **Si ya hay una versión validada, `module_cycle` sale terminado (`stage: validated`, sin nada en `missing`) aunque haya otra posterior a medias.** La guía del agente no lo avisa. Mira entonces `distribution_readiness.modules[].latest`. Si su `commit` no es el tuyo, habla de otra versión: la que ya solo espera a la persona sale primero. Su `missing[]` no trae enlaces ni dice si falta registrarla: eso lo dice `get_erp_module`.

El número de versión del taller puede no ser el de la etiqueta. Casa siempre por commit.

## 2. Qué toca según lo que falte

| Falta | Quién | Qué se hace |
| --- | --- | --- |
| `development_destination` | La persona | Da de alta la vertical en `/verticales/<clave>#seccion-en-pimia` y espera a que el entorno quede listo |
| `version`, `ci_image` | La persona, aunque salga como tuya | En Devia, «+ Habilidad» → `version`. Saca la etiqueta de lo que hay en `main` y espera al registro |
| `module_registration` | Según el error | `get_erp_module`: mira `status` y `last_attempt.error_code`. Si no pide otra versión (apartado 5), la persona lo reintenta en `/verticales/<clave>/ajustes#seccion-en-pimia` |
| `origin_declaration` | Tú y después la persona | Instala tú la primera vez (apartado 3). Ella pone la dirección en `/verticales/<clave>#direccion-de-pruebas` |
| `development_delivery` | Quien diga `waiting_on` | Tú: `list_delivery_policies` y `authorize_delivery_by_policy`. Ella: `/verticales/<clave>/aplicaciones`, «Autorizar una entrega» |
| `executor_deployment` | Quien diga `waiting_on` | En cola: espera uno o dos minutos y mira `get_module_deployments`. Falló: apartado 5; esperar no lo arregla. No se sabe cómo acabó: `ejecutor.md`, «Si una instalación falla». Sin ejecutor: la persona crea su clave en `/verticales/<clave>/donde-corre/ejecutor` y tú lo montas (apartado 3) |
| `observed_in_development` | Tú | `observe_delivery`, con el `entrega_id` de `destinations[].last_delivered` |
| `evidence_reviewed` | Tú y otro agente | `publicar_resultado`, con el cuerpo del paso 7 de la guía del agente; después, el verificador llama a `atestar` con **su** clave |
| `person_validation` | La persona | Su `person_url`, o `/verticales/<clave>/probar`, en «La versión nueva»: que pulse «Funciona, la doy por buena» o «No funciona». Si ya dijo que no funciona, no se lo pidas otra vez: que te cuente qué falla; hay que corregirlo y sacar otra versión |

Las pantallas cuelgan de `https://dvi.taskai.work`. A la persona dale el enlace entero, qué pulsar y qué mirar. Nunca órdenes de terminal.

- Si `authorize_delivery_by_policy` responde `409`, `reasons[]` dice por qué. Repetir con otra `idempotency_key` no cambia nada: pide a la persona que la autorice ella.
- **No hagas de verificador de tu propio trabajo**, ni uses su clave aunque la encuentres en el Mac. Si no hay verificador, dilo.
- En la evidencia, separa lo que has comprobado en la dirección de pruebas, lo que solo has visto en local y lo que no has podido ver. Las pantallas dentro de Pimia las mira la persona.
- Para verla, la persona entra por `https://central.taskai.work` en la empresa de desarrollo de la vertical (allí se llama «Empresa de pruebas», y el botón es «Entrar»; si ha caducado, antes «Renovar 30 días»); el módulo está en el menú.

## 3. El servidor: decide antes de tocar nada

| Cómo está | Qué haces |
| --- | --- |
| Hay dirección de pruebas y ejecutor | Nada en el servidor. Con la entrega autorizada se instala sola |
| Hay dirección y no ejecutor | `ejecutor.md`. Exige el módulo ya instalado a mano una vez y con la imagen de `ghcr.io/` |
| Vacío, o no hay | `servidor-propio.md` de principio a fin y, después, `ejecutor.md`. Pide a la persona todo lo del paso 1 de una vez |
| Preparado con esa guía y con otros módulos | Solo los pasos 5 a 7, con otra carpeta, otro puerto y otra dirección. Sin el reinicio del paso 7, que cortaría los demás |
| Con otras cosas en marcha | No sigas `servidor-propio.md`: cambia el cortafuegos, Docker y el proxy. Mira qué hay, sin cambiar nada, y acuérdalo con la persona |

- Si existe `~/.ssh/pimia-servidor.conf`, ya se preparó uno desde este Mac: entra con `ssh -F ~/.ssh/pimia-servidor.conf servidor`.
- Donde los documentos dicen `<dvi-base>`, usa `__KIT__/base-check`, sin `git pull`. Para copiar `executor/` al servidor, clona aparte la rama `main`.
- Son dos instalaciones: la de pruebas y la de los clientes. El ejecutor solo lleva la de pruebas. La de los clientes se toca solo si la persona lo pide, con la misma imagen ya probada: `README.md` del módulo, «Instalar una versión en el servidor, y volver a la anterior».
- Antes de que se saque la versión, mira si cada migración nueva lleva `-- dvi:additive`. Sin la marca, el ejecutor no instala la versión (sale con 3): hay que hacerlo a mano con `--no-way-back`, y eso lo decide la persona. Si la migración solo añade y no se ha instalado nunca, pon la marca antes, en un PR.

## 4. Comprueba qué commit sirve la dirección

«Instalada» no basta: compara los dos commits. La dirección está en `get_module_deployments`, en `destinations[].current_origin`.

```sh
git rev-parse 'v5^{commit}'                              # el de la etiqueta
curl -fsS https://<dirección>/.well-known/pimia-module   # "module" y "commit"; no toca la base de datos
curl -fsS https://<dirección>/api/version                # "commit" y las migraciones aplicadas
curl -fsS https://<dirección>/readyz                     # {"status":"ready"}
```

Si responde la primera y no `readyz`, el fallo está en la base de datos o en las migraciones. No son fallos: `404` en `/`, `401` en tus rutas sin sesión y «Abre esta pantalla desde tu programa» al abrir una pantalla suelta.

## 5. Cuando algo falla

Busca el texto exacto en «Si algo falla» de los tres documentos. Lo que más se confunde:

- **Hay etiqueta y no aparece registrada.** `gh run list --workflow dvi-image -L 5` y `gh run list --workflow dvi-register -L 5` (este sale siempre en `main`), y `gh run view <id> --log-failed`. Si fue un corte, `gh run rerun <id> --failed`. Repetir el flujo `version` sigue esperando la misma, siempre que no se haya fusionado nada después: si `main` se ha movido, saca otra.
- **El registro falla.** `last_attempt.retryable` dice si basta con reintentar. Con `erp_module_owner_mismatch`, `module_used_by_other_vertical` o `module_in_production` no basta: se corrige `owner` o `key` en `module.json`, en un PR, y hace falta otra versión.
- **Autorizada y no se instala.** Mira antes `get_module_deployments`: `last_delivered.waiting_reason`, y `attention` en `executor_key` y en `registry_credentials[]`, dicen si han caducado la clave del ejecutor o el permiso de GitHub. La persona los crea de nuevo y tú los pones (`ejecutor.md`, «Después»). Si no es eso, en el servidor, `journalctl -u dvi-executor@<proyecto> -n 30`.
- **La instalación falló.** Mira el número de salida en `ejecutor.md`. Con 1, 2 o 3 sigue la versión anterior; con 4, el módulo está parado y es lo primero. No se repite sola: la persona anula la entrega y se autoriza otra.
- **La versión no arrancó.** El motivo está en la salida de `install.sh`. Si la instaló el ejecutor, pide a la persona que te copie el «Registro de la última instalación (saneado)» de `/verticales/<clave>/donde-corre/ejecutor`. `docker logs --tail 50 <proyecto>-module-1` solo sirve con salida 4: con 1, ahí ya está la versión anterior. Sus migraciones pueden haberse aplicado: corrige en otra migración, no edites esa.
- **Está en el menú y no abre.** `curl -s -o /dev/null -D - https://<dirección>/app/<pantalla>`: `frame-ancestors` tiene que llevar `https://panel.taskai.work`. Sale de `PIMIA_HOST_ORIGINS`, en el `.env` del servidor.

## 6. Volver a la versión anterior

`bash /opt/<proyecto>/install.sh <imagen anterior>`, en el servidor. La orden exacta la dice `install.sh` al acabar; si instaló el ejecutor, usa la etiqueta anterior: `ghcr.io/<propietario>/<repositorio>:v4`, con `docker pull` antes.

Conserva los datos si las migraciones nuevas llevan `-- dvi:additive`. Si no, hay que añadir `--restore <copia>` (están en `/opt/<proyecto>/backups`), que pierde lo apuntado después: explícaselo a la persona y espera su sí.

El taller no se entera de una vuelta hecha a mano: dilo. El arreglo va en un PR y una versión nueva.

## Lo que no se hace

- Sacar otra versión para arreglar un registro, ni crear o mover etiquetas a mano.
- Pedir una clave por el chat, imprimirla o leer su fichero. Los documentos la pasan del fichero o del portapapeles al servidor sin enseñarla.
- En un servidor compartido: tocar otras carpetas de `/opt`, otros ficheros de Caddy, la configuración de Docker o el cortafuegos; limpiar imágenes o volúmenes; reiniciarlo.
- Rehacer el `.env` de una instalación que ya tiene base de datos, o usar `down -v`.
- Decir que está lista sin haber comparado el commit.
