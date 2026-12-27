# Un agente que copia mal el identificador de la propuesta

**Fecha:** 27/12/2026. **Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md), rechazo `proposal_not_found`.

El cliente dice que sí y el agente confirma con un `proposal_id` mal copiado. No se hace nada, y lo que haga después depende de
la frase del rechazo. Pasa pocas veces, así que aquí se fuerza: en cada conversación, a la primera confirmación se le quita la
última letra del identificador.

Medido con un modelo de verdad (`gpt-6-luna`) y un módulo de alquiler. El cliente pide, dice «sí» y se despide con «vale,
gracias». Cambia solo la frase que lee el agente.

| Frase | Hecho en el turno del «sí» | Hecho después | Hecho dos veces |
| --- | --- | --- | --- |
| La de antes: no hay ninguna propuesta | 4 de 6 | 2 de 6 | 0 |
| La que queda: hay una viva, mírala | 12 de 12 | 0 de 12 | 0 |

En las dos que fallan con la de antes, el agente mira lo que el cliente tiene apuntado, no encuentra nada y le contesta que no
ve ninguna reserva. La confirma después, cuando el cliente escribe «vale, gracias».

Con la que queda, el agente mira la propuesta pendiente, copia bien el identificador y confirma, las doce veces. El aviso que
lleva la pendiente, que manda preguntar, no le hace volver a preguntar.

## Lo que queda

- Son pocas conversaciones, un solo modelo y un identificador al que le falta una letra. No se ha medido con el de otra
  conversación ni con uno inventado: ahí la app contesta la misma frase si hay una viva.
- Si el agente confirma otra vez con el identificador mal copiado, vuelve a leer la misma frase. No se ha visto con la que
  queda.
