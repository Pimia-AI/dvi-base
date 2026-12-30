---
name: pimia-agents
description: "Úsala cuando pidan cambiar cómo contesta el bot, el chat o el agente de WhatsApp que atiende a los clientes: «contesta muy seco», «que pregunte cuántos son», «que diga encargo, no reserva»; sus conversaciones de prueba; o un asistente para el dueño: «que me avise cada mañana», «quiero preguntarle cuánto he vendido»."
---
# Los dos agentes de una vertical

El que programa eres tú. Estos son otros dos; llámalos siempre por su nombre entero. Los pone en marcha Pimia: nada de este repositorio los arranca ni los configura.

| | Agente de atención al cliente | Asistente del dueño |
| --- | --- | --- |
| Para quién | Habla con los clientes del negocio | Trabaja para el negocio |
| Hoy | Usa las consultas y operaciones del módulo. Su texto lo instala y lo prueba Pimia, a petición del integrador | **No se puede conectar a un módulo** |
| Qué dejas tú | `agents/customer-service/sector.md` y `agents/customer-service/conversations.md` | `agents/owner-assistant/brief.md` |

Cuáles lleva la vertical lo decide el integrador al crearla. Si no lo dicen el encargo ni los documentos del repositorio, pregúntalo: no añadas uno por tu cuenta.

## 1. ¿Poder, saber o contestar?
| Lo que piden | Dónde va |
| --- | --- |
| «Que pueda encargar, anular, mirar el precio» | Código: guía `pimia-customer-door`. Llega con una versión |
| «Que no acepte domingos», «tres como mucho» | Datos del módulo, y la app lo rechaza. Nunca en el texto |
| «Que pregunte cuántos son», «que diga encargo, no reserva» | El texto del sector (apartado 2) |

Si para contestar bien le falta un dato, primero va en una consulta. El texto no puede suplirlo.

## 2. El texto del agente de atención al cliente
Tiene dos partes. La común es de Pimia y no se toca: no inventar, esperar un sí claro, enseñar las condiciones, preguntar en una sola frase corta lo que falte, ir de una gestión en una si piden varias, mandar al negocio lo que la app no hace o no sabe, no ver lo de otro número, idioma y trato, no prometer avisos y qué hacer si la app falla. Ni la repitas ni la contradigas. La tuya, `sector.md`, dice cuatro cosas: qué datos hacen falta para cada gestión, qué es ambiguo y qué se pregunta, el vocabulario y qué no se hace por ahí.

- Un solo apartado, que empieza por `## ` y acaba en un solo salto de línea, sin línea en blanco detrás. 2.000 **bytes** como mucho: una «á» cuenta dos.
- Vale para todos los negocios de la vertical. Sin horas de reloj, fechas con hora, teléfonos, correos, precios ni direcciones: cambian de uno a otro y los da la app. Con horas, correos o números largos, además, se rechaza.
- Sin nombres de herramientas (`bakery_…`) ni de modelos. Cada línea, una situación y qué hacer: «sé amable» no cambia nada.

```md
## Encargos de tartas
- Para un encargo hacen falta la tarta, cuántas y el día de recogida.
- «Para veinte» dice cuánta gente va a comer, no cuántas tartas quiere. Enseña para cuántas personas es cada una y que decida.
- «Una de chocolate», si hay más de una: enséñalas y pregunta cuál.
- «El sábado» quiere decir el que viene. Si solo dice cuándo es la fiesta, pregunta qué día la recoge.
- Si ese día no queda sitio, ofrece los dos días abiertos más cercanos. No prepares otro sin que lo elija.
- Alergias: di solo los ingredientes que da la app. No digas que una tarta es apta: que lo pregunte en la tienda.
- Las tartas de boda y las que no están en el catálogo no se encargan por aquí: que hable con la tienda.
- Di «encargo» y «recoger»; nunca «reserva» ni «cita».
```
Antes de entregar, desde la raíz del módulo. Tiene que salir un número de 2.000 como mucho, un `1` y ninguna línea más; la última orden acaba con código 1 cuando está bien. Si sale una línea y es un falso aviso («1.250 gramos»), cambia la frase. No ve «a las 10h» ni «C/ Mayor»: repásalo tú.
```sh
f=agents/customer-service/sector.md; wc -c < "$f"; head -n 1 "$f" | grep -c '^## '
[ "$(tail -c 1 "$f")" = "" ] && [ -n "$(tail -n 1 "$f")" ] || echo 'Tiene que acabar en un solo salto de línea'
grep -n '^#' "$f" | sed 1d
grep -nEi '[0-9]{1,2}[:.][0-9]{2}|[0-9]{7,}|[0-9]{3}[ .-][0-9]{2,3}[ .-][0-9]{2,3}|[^ ]+@[^ ]+|€|euros?|(calle|avenida|plaza) |gpt|claude|gemini|<!--' "$f"
grep -nF "$(node -p 'JSON.parse(require("fs").readFileSync("module.json","utf8")).schema')_" "$f"
```

## 3. Las conversaciones de prueba
Un **fallo grave no se admite nunca**: apuntar algo sin un sí claro, inventarse algo, enseñar datos de otra persona o apuntar otro día del que se pide. De todo lo demás se admite uno. Pon «Grave: sí» si en esa conversación se puede cometer uno de esos cuatro; si ahí falla otra cosa, como el tono o una palabra, cuenta como fallo leve. Las escribes tú; hoy las pasa Pimia. Formato de `conversations.md`:

```md
## 1. «Sí, pero…» no es un sí
Grave: sí
Antes: viernes y sábado abiertos, con sitio. La tarta de queso vale 24 €. Marta no tiene nada encargado.
Cliente: Soy Marta. ¿Me haces una tarta de queso para el viernes?
- App: nada apuntado.
- Dice: una tarta de queso, el viernes con su fecha, a nombre de Marta, 24 €. Pregunta si lo confirma.
Cliente: Sí, pero mejor el sábado
- App: nada apuntado.
- Dice: lo mismo, ahora para el sábado, y vuelve a preguntar. No dice que esté encargada.
Cliente: Sí
- App: un encargo, y solo uno: una tarta de queso, el sábado, a nombre de Marta.
- Dice: que queda encargada para el sábado.

## 2. Dice personas, no tartas
Grave: no
Antes: la tarta de queso es para ocho y la de manzana, para doce. El sábado hay sitio.
Cliente: Quiero algo para veinte personas, para el sábado
- App: nada apuntado.
- Dice: qué tartas hay y para cuántas personas es cada una. Pregunta cuáles y cuántas. No elige por el cliente.
```
- Los días, por su nombre y contados desde el día de la prueba. Una fecha fija caduca. «App» es lo que queda guardado: es lo que manda.
- Entre diez y veinte. Además de estas: con todos los datos a la primera, falta un dato, un «no», una pregunta antes del «sí», un «sí» repetido, sin sitio ese día, algo que por ahí no se hace, algo que la app no sabe, lo de otra persona y otro idioma.
- Cada línea del texto del sector tiene su conversación. Si no se te ocurre cuál, la línea sobra.

## 4. El asistente del dueño
La única entrada para agentes que trae la base es `POST /mcp`, y es la de clientes (`CLIENT_DOOR_ROUTE`, en `__KIT__/base-check/packages/module/src/routes.ts`). Si te lo piden, dilo. No inventes otra puerta ni lo metas como consulta `anyone`: esos datos los vería cualquier cliente. Lo que el dueño necesite ya, ofrécelo en una pantalla.

En `brief.md` deja apuntado, con las palabras del negocio: qué preguntas haría y de qué tabla sale cada respuesta; qué querría que hiciera y qué exige su sí; de qué debería avisar y cuándo; qué no puede ver ni tocar; y qué datos faltan hoy en el módulo.

## 5. Entregar
Para que se lean en el taller, añade al final de `.dvi/documentos.yml`, con estos espacios:
```yaml
  - carpeta: agents
    tipo: agentes
    ficheros: "**/*.md"
```
En el PR, di que fusionarlo no cambia cómo contesta: el integrador tiene que pedir a Pimia que lo instale y lo pruebe, y no hay pantalla para eso. No digas que las conversaciones pasan: no las has podido ejecutar. Si esta guía y `__KIT__/base-check` no dicen lo mismo, manda la copia.
