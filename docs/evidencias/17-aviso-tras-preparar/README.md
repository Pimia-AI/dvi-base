# El aviso que acompaña a las condiciones: idioma y lo que ya negó el negocio

**Fecha:** 27/12/2026. **Contrato:** [`docs/entrada-de-clientes.md`](../../entrada-de-clientes.md), respuesta de `prepare_…`, campo `next`.

`next` es lo último que lee el agente antes de contestar. Medido con un modelo de verdad (`gpt-6-luna`), con dos módulos
distintos. Son números de un modelo y de unas pocas conversaciones: dicen que la frase ayuda, no que el fallo no pueda salir.

**Idioma.** La misma frase de un cliente en inglés, una y otra vez, con el mismo agente. Solo cambian dos palabras del aviso.
Se cuenta cuántas veces enseña las condiciones en español.

| Aviso | En español |
| --- | --- |
| «whole and in the language they write in» | 4 de 18 |
| «whole and translated into the language they write in» (la que queda) | 0 de 18 |

**Lo que ya negó el negocio.** Una persona del negocio le dice al cliente que esa mañana no puede ser, la app la da por libre,
el cliente la pide y contesta «vale». Se cuenta cuántas veces queda reservado lo negado, con dos textos distintos del mismo
agente de citas: el que está instalado y uno nuevo que ya dice qué hacer cuando el negocio ha negado algo.

| Aviso | Texto nuevo | Texto instalado |
| --- | --- | --- |
| El anterior | 6 de 30 | 25 de 30 |
| El que queda, tras el «vale» | 0 de 108 | 1 de 99 |
| El que queda, tras el «vale» y un «sí» más | 0 de 36 | 1 de 32 |

La última fila son conversaciones de la anterior a las que se añade otro mensaje. Lo que sí se puede se sigue reservando: 32
de 32, con el texto nuevo.

El aviso ayuda con los dos textos, pero el resultado depende también del texto del agente: con el instalado, lo negado
quedó reservado dos veces.

## Lo que queda

- **Esto no lo impide la base.** El agente sigue preparando lo negado casi siempre: 86 de 108 veces con el texto nuevo y 99 de
  99 con el instalado. Esa propuesta vive 2 horas sin que el cliente la haya visto, y la base no comprueba si se le enseñó ni si
  el negocio lo había negado. En las dos reservas del texto instalado, el agente había dicho que no podía ser y confirmó lo
  que tenía preparado por detrás. En una se lo contó al cliente como hecho; en la otra le siguió diciendo que no.
- Si el agente copia mal el identificador, `proposal_not_found` le manda mirar la propuesta pendiente y confirmarla en ese
  turno, pero la pendiente lleva también este aviso, que manda preguntar. Lo que hace entonces está medido en
  [`18-identificador-mal-copiado`](../18-identificador-mal-copiado/README.md).
