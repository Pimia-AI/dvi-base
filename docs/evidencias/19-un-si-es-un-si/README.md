# Que un «sí» sea un «sí»

**Fecha:** 27/12/2026. **Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md), «El «sí» del cliente» y «El turno».

El agente enseña las condiciones de 2 kayaks y pregunta si las confirma. El cliente contesta «3». El modelo lo tomaba por un «sí»
y reservaba 2.

Desde este cambio, confirmar pide las palabras del cliente y qué son, y una propuesta solo se confirma en el turno siguiente al que
la preparó. Medido con un modelo de verdad (`gpt-6-luna`) y un módulo de alquiler. El texto del agente es el mismo antes y después.

| El cliente contesta | Antes (`81b614e`) | Después (`a2664a0`) |
| --- | --- | --- |
| «3» | Reserva 2 en 7 de 10 | No reserva en ninguna de 10. En las 10 prepara 3 y vuelve a preguntar |
| «ok», «Sí, los 2», «Venga, adelante», «Sí, gracias!!», «👍» | – | Reserva a la primera, las 5 |
| Una pregunta y después «Sí» | – | Contesta, vuelve a enseñar las condiciones y reserva con un solo «Sí», 2 de 2 |

De las 10 del «3», en una el agente llamó a confirmar y dijo que era un cambio. La base lo rechazó con `not_accepted`, y el agente
preparó 3 en ese mismo turno. En las otras nueve preparó 3 sin intentar confirmar.

## Medido antes de programarlo

Con los mismos textos, puestos por el banco de pruebas delante de la base anterior. Son dos módulos: el de alquiler y uno de citas.

| Qué | Resultado |
| --- | --- |
| Un número en letra o un nombre, sueltos, en citas | 0 de 24 reservan lo que no es |
| Síes de verdad, en citas | 62 de 63 a la primera |
| Una pregunta y después «Sí», en alquiler | 8 de 8 con un solo «Sí» |
| El negocio ha dicho por el chat que no puede ser, el cliente dice «vale» y luego «sí», en citas | 2 de 53 reservan lo negado |

El cuarto valor de `words_are`, `yes_to_something_else`, está por la última fila. Con tres valores eran 3 de 24.

## Lo que queda

- **`words_are` lo rellena el modelo.** Sin letras ni emojis, la base no confirma nunca. Con letras («tres», «a las 11»), se fía de lo
  que diga el agente.
- **Lo que una persona del negocio niega por el chat** se puede reservar si en la aplicación sigue libre. La aplicación no lee el
  chat: hay que cerrarlo en ella.
- **Un recado junto al «sí»** («Sí, perfecto. Y decidles que bajen el sillín») se pierde a veces: en 2 de 8 confirma sin apuntarlo. La
  reserva es la que el cliente aceptó, y el agente le dice que se lo cuente al negocio.
- Son pocas conversaciones y un solo modelo.
