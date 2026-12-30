# Kit del integrador: Devia conectada al taller

Prepara un Mac para programar el módulo de una vertical con **Devia**, el programa con el que se le encarga el trabajo a tu propio agente (Claude Code o Codex).

```sh
git clone https://github.com/Pimia-AI/dvi-base.git
dvi-base/integrator-kit/install.sh --access <fichero del acceso descargado del taller>
```

Si la vertical es nueva, crea también el módulo desde la plantilla, su repositorio privado en GitHub, y lo vincula y da de alta en el taller. Pregunta la clave del módulo y el repositorio antes de crear nada, y solo se para para que la persona deje al taller leer el repositorio. Si se corta, al repetirlo sigue por donde iba.

Hace falta: Node 24.22 o posterior, Docker Desktop en marcha, GitHub CLI con la sesión iniciada y un agente con la sesión iniciada.

| Qué deja | Dónde |
| --- | --- |
| Devia, la aplicación y su motor, en versiones fijas (`versions.env`) | `/Applications/Devia.app`, `~/.cezar` |
| El módulo | `~/Pimia/<repositorio>` |
| Dos copias de dvi-base: para comprobar y para la vista previa | `~/Pimia/.kit/<repositorio>` |
| La conexión con el taller, el flujo de los encargos (`quick-task`, el que sale elegido) y el de sacar versión (`version`), y el botón que arranca el módulo en la vista previa | `.ai/cezar/` del módulo, que git no ve |
| Las guías del agente | `.claude/skills` y `.agents/skills` del módulo, que git no ve |

Se puede repetir después de un `git pull`, y así se pone todo al día. Conserva el módulo y los ajustes. Los flujos `quick-task` y `version` y las guías `pimia-…` se ponen siempre como los trae el kit: para algo propio, usa otro nombre.

## Las guías del agente

Son instrucciones que sigue tu agente de programación al hacer algo de Pimia. Son cinco y vienen puestas (`skills/`):

| Guía | Para qué |
| --- | --- |
| `pimia-module` | De lo que pide un negocio a tablas, rutas, pantallas y pruebas |
| `pimia-screens` | Pantallas con el kit visual |
| `pimia-customer-door` | Que los clientes pregunten, encarguen o reserven hablando con un agente |
| `pimia-agents` | El agente de atención al cliente y el asistente del dueño |
| `pimia-delivery` | Del PR fusionado a que la persona valide la versión |

No hay que elegirlas: el agente usa la que venga al caso. Si quieres asegurarte, elígela en «+ Habilidad»; el encargo sigue acabando comprobado y con su PR.

## Devia

En español y en inglés, y sin enviar datos de uso. Está hecha a partir de [Cezar](https://github.com/open-mercato/cezar), de Open Mercato, con licencia MIT; por eso su carpeta se llama `~/.cezar`.

La aplicación va con firma local, sin cuenta de desarrollador de Apple. El kit comprueba cada fichero con la suma de `versions.env`. Al ponerla al día, macOS vuelve a pedir los permisos de micrófono, avisos y carpetas. Las versiones anteriores del motor se quedan en el menú Versiones.

`--devia <carpeta>` la instala desde una carpeta en vez de descargarla. No vale una que haya llegado por el navegador o por AirDrop, porque macOS bloquearía la aplicación.

## Lo que hay que saber

El trabajo se encarga en Devia. Lo que se define en el taller (requisitos y decisiones) lo lee el agente al empezar cada encargo.

Si el agente pregunta algo, espera sin límite mientras Devia siga abierta; cerrar la ventana no la cierra. Si sales de ella (⌘Q) o apagas el Mac con una pregunta pendiente, podrás contestarla, pero ese encargo ya no se comprueba ni abre su PR. La espera se cambia en Ajustes, en «Cierre por inactividad de las sesiones en espera» (0 es sin límite); el instalador respeta la que pongas, salvo 15 minutos, que es la que trae Devia.

El agente trabaja con tu usuario y puede ejecutar cualquier orden, como cualquier agente de programación.

**Pendiente:** Windows y Linux, y desinstalar.

`tests/simulate-new-vertical.sh <carpeta con Devia>` recorre una vertical nueva con un taller y un GitHub simulados; `tests/simulate-devia.sh <carpeta con Devia>`, solo la instalación de Devia, en un Mac sin nada y sobre lo que ya hubiera.
