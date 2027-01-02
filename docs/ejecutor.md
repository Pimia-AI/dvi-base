# El ejecutor: que las versiones se instalen solas

El ejecutor es un programa pequeño que corre en el servidor del integrador. Pregunta al taller cada 30 segundos si hay una versión autorizada, la descarga, la instala con el `install.sh` del módulo y dice cómo ha quedado. Con él no hay que entrar en el servidor en cada versión, y el taller sabe cuál está puesta: sin eso, no puede dar por buena una versión.

- **Solo sirve para la instalación de pruebas.** La de los clientes se actualiza a mano, con la misma imagen ya probada.
- **No abre ningún puerto.** Es él quien pregunta. El taller elige qué versión, nunca qué orden se ejecuta.
- **Tiene el control de Docker**, que en la práctica es el del servidor. Todo lo que ejecuta es de `root`, y el código está a la vista en [`executor/`](../executor/).

Eres el agente del integrador. Las órdenes las ejecutas tú; la persona solo hace lo del paso 1.

## Antes de empezar

- El módulo ya está instalado a mano una vez y responde: [Tu servidor desde cero](servidor-propio.md), completa. Sus datos (`<proyecto>`, `ssh -F ~/.ssh/pimia-servidor.conf servidor`) son los de aquí.
- La persona ha puesto la dirección de pruebas en el taller (paso 6 de [la guía del agente](guia-del-agente.md)).
- La imagen que está en marcha viene del registro de GitHub, no construida en el propio servidor. Mírala con `docker inspect --format '{{.Config.Image}}' <proyecto>-module-1`: tiene que empezar por `ghcr.io/`. Si no, entra en el registro con el permiso de la persona ([Tu servidor desde cero](servidor-propio.md), paso 4), descarga la misma versión e instálala con `install.sh`: sin eso, el ejecutor no podría descargar las siguientes.
- El `install.sh` del módulo es el de la plantilla actual. Si es anterior, el instalador lo dice: copia el de `template/deploy/install.sh` a `deploy/` del módulo y a `/opt/<proyecto>/`.

## 1. Lo que le pides a la persona

Dale el enlace `https://dvi.taskai.work/verticales/<clave de la vertical>/donde-corre/ejecutor` (allí el ejecutor se llama «el instalador») y dile:

1. que pulse «Poner el instalador en un servidor», elija el destino, ponga el nombre del servidor, escriba para qué es y pulse «Crear»;
2. que pulse **«Descargar»**. La clave se enseña una sola vez y queda en su carpeta de descargas, en un fichero que acaba en `.dvi-token`. No se pega en el chat.

## 2. Móntalo

En tu máquina, con `<dvi-base>` la ruta de tu clon, al día (`git pull`):

```sh
scp -F ~/.ssh/pimia-servidor.conf -r <dvi-base>/executor servidor:/root/
ssh -F ~/.ssh/pimia-servidor.conf servidor 'bash /root/executor/install.sh <proyecto> --key-from-stdin' < ~/Downloads/<nombre>.dvi-token
```

La clave va del fichero al servidor sin que la veas. Si tu sistema no te deja leer la carpeta de descargas, pide a la persona que mueva el fichero a otra.

Al final dice `Ejecutor en marcha`, con el nombre que puso la persona y la vertical. Comprueba que es la tuya. Después, borra el fichero descargado y `/root/executor`: en el servidor queda una copia en `/opt/dvi-executor`.

**Qué hace:** crea el usuario `dvi-executor`, descarga Node solo para él y comprueba que es el oficial, copia el permiso de descarga de imágenes que ya diste a `root`, prueba la clave con el taller y lo deja como servicio, que vuelve solo si el servidor se reinicia. En la carpeta del módulo solo puede leer el `.env` y escribir las copias. Si algo falla lo dice, y puedes repetirlo.

## 3. Compruébalo con una versión

1. Llama a `retomar`: `executor_deployment` sigue en `module_cycle` hasta que se instale una versión, pero ahora te espera a ti y ya no dice que falte el ejecutor.
2. La versión tiene que estar autorizada para el entorno de desarrollo. Si la persona activó que cada versión se entregue sola, la autorizas tú con `authorize_delivery_by_policy`. Si no, o si te responde `409`, dale `https://dvi.taskai.work/verticales/<clave>/aplicaciones`.
3. En un minuto, míralo en `get_module_deployments`, y en el servidor con `journalctl -u dvi-executor@<proyecto> -n 20`.

La primera vez puede ser la misma versión que ya instalaste a mano: la vuelve a poner y el taller la da por instalada.

## Si una instalación falla

`install.sh` vuelve solo a la versión anterior. El taller dice con qué número salió:

| Número | Qué ha pasado | Qué haces |
| --- | --- | --- |
| 1 | No se ha instalado; sigue la anterior, con sus datos | Corrige y saca otra versión |
| 2 | Falta algo en `/opt/<proyecto>` | Vuelve a lanzar el instalador del ejecutor (abajo) y mira lo que dice |
| 3 | De esa versión no se podría volver sin perder datos | Instálala tú: `bash /opt/<proyecto>/install.sh <imagen> --no-way-back` |
| 4 | El módulo está parado | Mira el servidor ya: el mensaje dice dónde está la copia |

Una entrega que falla no se repite sola. Cuando esté resuelto, la persona la anula y se autoriza otra.

**Si el taller no sabe cómo acabó** (por ejemplo, porque el servidor se reinició a mitad), esa entrega todavía no se puede anular y el ejecutor no instala nada más. Mira en el servidor qué versión corre y que no haya ninguna instalación en marcha, y dale a la persona `https://dvi.taskai.work/verticales/<clave>/probar`. Si no se instaló, que pulse «No se puso»; después la anula y se autoriza otra. Si sí, que abra «Lo he mirado y sí quedó puesta» y pulse «Quedó puesta».

## Después

Todo se hace con el mismo guion. Los datos y el módulo no se tocan.

| Para | En tu máquina, `ssh -F ~/.ssh/pimia-servidor.conf servidor '…'` |
| --- | --- |
| **Cambiar la clave.** Dura 90 días y el taller avisa 14 antes: la persona pulsa «Clave nueva», «Crear la clave nueva» y «Descargar» en la misma pantalla | `'bash /opt/dvi-executor/install.sh <proyecto> --key-from-stdin' < <fichero>` |
| **Cambiar el permiso de descarga de imágenes**, cuando caduque el token de GitHub: repite el paso 4 de [Tu servidor desde cero](servidor-propio.md) y, después | `'bash /opt/dvi-executor/install.sh <proyecto>'` |
| **Actualizar el ejecutor:** copia otra vez la carpeta `executor` del paso 2 y | `'bash /root/executor/install.sh <proyecto>'` |
| **Quitarlo.** La persona lo retira además en el taller | `'bash /opt/dvi-executor/install.sh <proyecto> --remove'` |

Si tienes varios módulos de pruebas en el servidor, cada uno lleva el suyo, con su clave.

## Si algo falla

| Lo que ves | Qué haces |
| --- | --- |
| `El taller no acepta esa clave` | Está caducada, retirada o sustituida por otra más nueva. Que la persona pida una «Clave nueva» en «Servidores», en el apartado «Instalador». Si no le sale, que cree otro instalador (paso 1) |
| `no es una clave del ejecutor` | El fichero es otro. El bueno acaba en `.dvi-token` y sale de «Servidores», en el apartado «Instalador», no de «Acceso de tu agente» |
| `El ejecutor no puede descargar la imagen` | El token de GitHub ha caducado o no tiene `read:packages`: paso 4 de [Tu servidor desde cero](servidor-propio.md) |
| `El módulo no está en marcha` | Instálalo antes a mano, o mira `docker logs <proyecto>-module-1` |
| `ya hay un ejecutor montado a mano` | Es de antes de este instalador. No lo toques sin acordarlo con la persona |
| La versión está autorizada y no se instala | `journalctl -u dvi-executor@<proyecto> -n 30` lo dice |
