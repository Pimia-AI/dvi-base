# Preparar y confirmar: lo que un cliente puede hacer hablando con un agente

**Fecha:** 26/12/2026. **Sobre:** `main` `f791592`. **Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md),
«Preparar y confirmar».

Hasta aquí, la entrada de clientes solo contestaba preguntas. Con esto un módulo puede dejar que el cliente haga algo
(reservar, anular…) sin que nada cambie hasta que haya visto las condiciones y diga que sí.

## Qué cambia

1. **`operations` en `clientDoor`.** El módulo escribe una sola función por operación, `run`. La base la publica como
   `<esquema>_prepare_<nombre>` y `<esquema>_confirm_<nombre>`, y añade `<esquema>_get_pending_proposal`.
2. **Preparar ejecuta y deshace; confirmar repite y compara.** Las propuestas, las repeticiones, la caducidad y el turno
   son de la base, con los nombres y los códigos que ya usa Boksia.
3. **Migración `0003` de la base**, `base_client_proposals`: datos de paso. Es la única tabla en la que el rol de ejecución
   puede borrar.
4. **Cuatro cabeceras más en `/mcp`:** `Conversation-Id`, `Turn-Id`, `Turn-Attempt` y `Context-Since`.
5. **Un cliente de prueba para los módulos**, `@dvi-base/module/testing/client-door`: habla por la entrada de verdad.
6. **Un fallo deja rastro.** Cuando falla una consulta o una operación, el módulo escribe una línea en su registro con la
   herramienta, la clase de error y el sitio del código. Nunca el mensaje, que puede llevar datos del cliente.
7. **Los nombres de las consultas bajan de 64 a 48 caracteres.** Con uno más largo, el conector de WhatsApp rechaza la
   lista entera.

**Para un módulo ya creado:** nada cambia mientras no declare operaciones, salvo la migración `0003`, que se aplica en su
siguiente `migrate`. Una consulta con un nombre de más de 48 caracteres impediría arrancar.

## Pruebas

| Orden | Resultado |
| --- | --- |
| `npm run typecheck` | Sin errores |
| `npm test` | 130 de 130 |
| `npm run test:db` | 49 de 49 (14 nuevas, en `client-operations.test.ts`) |
| `DVI_CHECK_IMAGE=1 npm run test:new-module` | 12 de 12 |

`client-door-upgrade.test.ts` sube a esta versión desde las dos bases anteriores y vuelve atrás: la imagen anterior sigue
lista sobre la base ya actualizada.

**Mutaciones**, las dieciséis cazadas: preparar sin deshacer; confirmar sin comparar las condiciones; confirmar en el turno
que preparó; dos cosas en un turno; sin cerrojo por cliente; una propuesta que no mira el teléfono, o que no mira la
conversación; `Context-Since` ignorado; el módulo puede cerrar la transacción; `tools/list` no retira el intento anterior;
con dos fichas se elige una; un rechazo no retira la propuesta anterior; lo que dijo el cliente se queda guardado; una
confirmación rechazada deja lo hecho; las operaciones se ofrecen a cualquiera; una propuesta caducada vale.

La del cerrojo sobrevivió la primera vez: con el grupo de conexiones frío, las confirmaciones simultáneas iban en fila. La
prueba abre ahora todas las conexiones antes.

## Sin probar

- La limpieza de cada hora dentro del servidor en marcha. Lo que borra sí está probado; el temporizador, no.
- Con un conector y un agente de verdad: se hará con el primer módulo que declare una operación.
