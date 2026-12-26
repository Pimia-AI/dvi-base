# El teléfono verificado: quién puede afirmarlo y qué recibe el módulo

**Fecha:** 26/12/2026. **Sobre:** `main` `4b4130c`. **Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md).

Es el primer paso para que un conector de WhatsApp, que sí sabe de quién es el teléfono, pregunte a un módulo por los
datos de su cliente.

## Qué cambia

1. **El módulo ya no recibe el teléfono verificado.** `customerCandidates` recibe las seis últimas cifras y nada más. Con
   el número entero, un módulo que lo devolviera como teléfono de un candidato, para «arreglar» uno guardado sin
   prefijo, identificaría a quien no es.
2. **Cada clave dice quién llama y qué puede afirmar** (`--caller`, `--verifies phone`; migración `0002` de la base). Con
   una que no puede afirmar teléfonos, `Contact-Verification: phone` es `403`. Las claves que ya existían se quedan sin
   nombre y sin poder afirmarlos.
3. **La contraseña del propietario sale del servicio que atiende peticiones.** Solo la lleva `migrate`, y las claves se
   gestionan con `run --rm migrate node server.cjs client-key …`.
4. **La base exporta menos.** Salen `createClientDoor`, `identifyClient`, `BASE_MIGRATIONS`, `BASE_HISTORY` y las
   funciones de las claves: ningún módulo las usa, y crear claves desde un panel es justo lo que no debe pasar.

**Para un módulo ya creado:** la plantilla no lo actualiza sola. Hay que quitar `phone` de `customerCandidates` si lo
usaba y mover `DATABASE_OWNER_URL` a `migrate` en sus dos ficheros de compose.

## Pruebas

| Orden | Resultado |
| --- | --- |
| `npm run typecheck` | Sin errores |
| `npm test` | 129 de 129 |
| `npm run test:db` | 35 de 35 |
| `DVI_CHECK_IMAGE=1 npm run test:new-module` | 12 de 12 |

`client-door-upgrade.test.ts` actualiza además desde la primera base con entrada de clientes (`4b4130c`): la clave que ya
estaba repartida sigue valiendo, no puede afirmar teléfonos, y la imagen anterior sigue lista al volver atrás.

**En contenedores**, con `template/deploy/compose.server.yaml` y la imagen de producción de `examples/notes`:

| Qué | Resultado |
| --- | --- |
| Variables `DATABASE_OWNER_URL` en el servicio `module` | Ninguna; `client-key` dentro de él dice que falta |
| `run --rm migrate … client-key create` y `list` | Dos claves, `muse` y `whatsapp`; no quedan contenedores ni claves en los registros |
| Clave `muse` con `app_connection` | 200 |
| Clave `muse` con `phone` | 403, `phone_not_allowed` |
| Clave `whatsapp` con `phone` | 200 |

**Mutaciones**, las cuatro cazadas: entregar el número entero al módulo; que cualquier clave afirme teléfonos; que el 403
dependa de si llega una conexión; devolver la contraseña a `module`.

## Sin probar

- Un conector de WhatsApp real contra un módulo.
- La actualización de un módulo ya desplegado en un servidor.
