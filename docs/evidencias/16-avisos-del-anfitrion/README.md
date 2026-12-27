# Los avisos del anfitrión de desarrollo no tapan el «Guardar»

**Fecha:** 27/12/2026. **Contrato:** [`docs/contrato-embebido.md`](../../contrato-embebido.md), mensaje `notice`.

En móvil, el aviso de «guardado» salía abajo a la derecha, encima del «Guardar» de la pantalla del módulo, y durante
3,5 segundos se quedaba las pulsaciones. Ahora ningún aviso las recibe, a ningún ancho, y en pantallas estrechas sale
arriba, sobre la cabecera del anfitrión y entre sus dos botones.

Comprobado en Chrome, con pulsaciones táctiles por debajo de 768 px y de ratón desde ahí. La pantalla es la de un módulo de
verdad con el «Guardar» al final de la página, y su API es de mentira. Se guarda, y con el aviso a la vista se vuelve a
pulsar «Guardar».

| Ancho | Antes: tapa el botón | Antes: la segunda pulsación guarda | Ahora: tapa el botón | Ahora: la segunda pulsación guarda |
| --- | --- | --- | --- | --- |
| 320 | Sí | No | No | Sí |
| 390 | Sí | No | No | Sí |
| 767 | Sí | No | No | Sí |
| 768 | Una esquina | Sí | Una esquina | Sí |
| 1280 | No | Sí | No | Sí |

A todos los anchos, el aviso está en el árbol de accesibilidad con su texto, dentro de la misma zona `aria-live="polite"`,
y el botón del tema de la cabecera responde con el aviso puesto.

## Lo que queda

- Dos avisos a la vez, o uno de varias líneas, bajan de la cabecera y tapan la parte de arriba de la pantalla del módulo
  mientras duran. No se quedan las pulsaciones.
- No se ha oído con un lector de pantalla: solo se ha mirado lo que el navegador le da.
