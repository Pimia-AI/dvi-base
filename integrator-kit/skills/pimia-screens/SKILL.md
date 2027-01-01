---
name: pimia-screens
description: "Úsala cuando pidan una pantalla, una lista, un formulario, un filtro, un buscador o un botón, o cuando algo «no se ve bien», «no se entiende» o «en el móvil se corta». Pantallas del módulo con el kit visual, de principio a fin."
---
# Pantallas con el kit visual
El kit está en `__KIT__/base-check/packages/kit`: lo que se importa, en `src/index.ts`; cada pieza en uso, en `showcase/main.tsx`. Lista, alta, ficha y edición completas: `__KIT__/base-check/examples/notes/src/ui/screens.tsx`. Si esta guía y esa copia no dicen lo mismo, manda la copia.

Si la pantalla necesita un dato, un filtro o una acción que las rutas del módulo aún no dan, sigue también la guía `pimia-module`.

Antes de escribir, decide:
- Qué viene a hacer aquí la persona. Esa es la acción negra (`Button` sin `variant`), y solo hay una por pantalla. Con la lista vacía, déjala solo en el `EmptyState` y quítala de la cabecera (`examples/notes` aún la enseña dos veces).
- Qué ve primero: lo que hay que atender hoy, sin tocar ningún filtro. Tres o cuatro columnas; lo demás, en la ficha.
- Qué es una entrada de menú (se declara en `ui.screens` de `module.json`) y qué cuelga de ella (`/app/orders/new`, `/app/orders/<id>`: no se declara). Una ruta que no cuelga de una declarada da `404` al recargar.

## 1. Lo que hay en el kit
| Pieza | Para qué | Props que importan |
| --- | --- | --- |
| `Screen`, `PageHeader` | Marco; título (el único `h1`) y acción | `width="narrow"` en formularios y fichas; `title`, `description`, `actions`, `aside`, `back={{ label, onClick }}` |
| `Section`, `DetailList` | Bloque con título; datos de una ficha | `title`; `items={[{ label, value }]}` |
| `TableToolbar`, `CountTabs`, `SearchInput` | Barra, filtro y búsqueda sobre la tabla | `label`, `value`, `onChange`, `tabs={[{ id, label, count }]}`. `onChange` da el valor, no el evento |
| `DataTable` | Lista | `caption`, `columns`, `rows`, `rowKey`, `empty`, `onRowClick`, `footer`. `secondary` esconde una columna por debajo de 768 px |
| `Field` + `TextInput`, `TextArea`, `Select` | Campo con su etiqueta, ayuda y error | `label`, `hint`, `error`. Fechas: `type="date"` o `type="datetime-local"`. `Checkbox` y `ChoiceGroup` (pocas opciones, a la vista) llevan su propio `label`: van sin `Field` |
| `Button` | Acciones | `variant="secondary"`, `"ghost"` o `"danger"`; `size="sm"`, `loading`, `icon` |
| `StatusBadge`, `Notice` | Estado de un dato; aviso en la pantalla | `tone`: `info`, `success`, `warning` o `danger`; `StatusBadge` admite además `neutral` y `muted`. En `Notice`, también `title` y `action` |
| `EmptyState`, `LoadingState`, `ModuleErrorState` | Vacío, cargando, error | `title`, `description`, `action`; `rows`; `error`, `onRetry` |

No hay ventana emergente, calendario, menú desplegable ni gráficos. Lo que falte se compone en `src/ui/` con HTML y las clases del kit (`border-border`, `text-muted-foreground`), como las celdas de `examples/notes`. Ninguna prueba busca colores puestos a mano en tu módulo: revísalo tú.

## 2. Lista con filtro y alta
```tsx
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Button, CountTabs, DataTable, EmptyState, Field, LoadingState, ModuleErrorState, Notice, PageHeader, Screen, TableToolbar,
  TextInput, useModule, useTitle, type ErrorLike, type ModuleApiError,
} from '@dvi-base/kit'

interface Order { id: string; customer: string; status: 'open' | 'done' }
const TABS: { id: Order['status']; label: string }[] = [{ id: 'open', label: 'Abiertos' }, { id: 'done', label: 'Entregados' }]
export function Screens() {
  const { path } = useModule()
  const [status, setStatus] = useState<Order['status']>('open') // aquí, para que siga puesto al volver de una ficha
  return path === '/app/orders/new' ? <NewOrder /> : <OrderList status={status} setStatus={setStatus} />
}

function OrderList({ status, setStatus }: { status: Order['status']; setStatus: (status: Order['status']) => void }) {
  const { api, go } = useModule()
  const [attempt, setAttempt] = useState(0)
  const create = <Button onClick={() => go('/app/orders/new')}>Nuevo pedido</Button>
  const [{ orders, error }, setState] = useState<{ orders?: Order[]; error?: ErrorLike }>({}) // sin ninguno: cargando
  useTitle('Pedidos')
  useEffect(() => {
    let current = true // al cambiar el filtro, la respuesta anterior ya no vale
    setState({})
    api.get<{ data: Order[] }>(`/api/orders?status=${status}`)
      .then(reply => ({ orders: reply.data }), (error: ErrorLike) => ({ error })).then(next => { if (current) setState(next) })
    return () => { current = false }
  }, [api, status, attempt])
  return (
    <Screen>
      <PageHeader title="Pedidos" actions={orders?.length === 0 ? undefined : create} />
      <TableToolbar><CountTabs label="Filtrar pedidos" value={status} onChange={setStatus} tabs={TABS} /></TableToolbar>
      {!orders && !error && <LoadingState />}
      {error && <ModuleErrorState error={error} onRetry={() => setAttempt(attempt + 1)} />}
      {orders && <DataTable caption="Pedidos de la empresa" rows={orders} rowKey={order => order.id}
        empty={<EmptyState title={status === 'open' ? 'No hay pedidos abiertos' : 'Aún no se ha entregado ninguno'} action={create} />}
        columns={[{ key: 'customer', header: 'Cliente', cell: order => order.customer }]} />}
    </Screen>
  )
}

function NewOrder() {
  const { api, go, host } = useModule()
  const id = useRef(crypto.randomUUID()) // uno por alta: reenviarla no la duplica
  const [customer, setCustomer] = useState('')
  const [{ saving, failure }, setState] = useState<{ saving?: boolean; failure?: ModuleApiError }>({})
  useTitle('Nuevo pedido')
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setState({ saving: true })
    try { await api.post('/api/orders', { id: id.current, customer }) }
    catch (error) { return setState({ failure: error as ModuleApiError }) }
    host.notify('success', 'Pedido guardado'); go('/app/orders', { replace: true })
  }
  return (
    <Screen width="narrow">
      <PageHeader title="Nuevo pedido" back={{ label: 'Pedidos', onClick: () => go('/app/orders') }} />
      {failure && !failure.errors && <Notice tone="danger" title="No se pudo guardar">{failure.message}</Notice>}
      <form className="mt-5 grid gap-5" noValidate onSubmit={submit}>
        <Field label="Cliente" error={failure?.errors?.customer}>{control => (
          <TextInput {...control} value={customer} onChange={event => setCustomer(event.target.value)} />)}</Field>
        <Button type="submit" loading={saving} className="justify-self-end">Guardar pedido</Button>
      </form>
    </Screen>
  )
}
```
## 3. Cuando algo no va bien
- **Vacío:** «aún no hay nada» dice cómo empezar; «el filtro no encuentra nada» dice que lo cambies.
- **Al guardar:** lo escrito se queda. Las claves de `errors` son las de los campos; si una no casa, la persona no ve nada.
- **`409 conflict`:** `Notice` con `tone="warning"`: otra persona lo cambió y cómo ver su versión. Mira `EditNote`, en `examples/notes`.

## 4. La pantalla vive dentro del panel
- `useModule()` da `api`, `go`, `host` y `session` (persona y empresa). Llama siempre con `api.get`, `api.post` o `api.put`, no con `fetch`: ponen el token y lo renuevan. Al panel se le avisa con `host.notify` (guardado, error) y `useTitle`. Todo lo demás, en `__KIT__/base-check/docs/contrato-embebido.md`, apartados 6 a 8.
- **Para moverte, siempre `go('/app/…')`.** Un `<a href="/app/…">` o un `ButtonLink` pierde la conexión con el panel y sale un error. `PageHeader` vuelve con `onClick`, no con `href`. A una pantalla de Pimia se va con `host.open('/ruta')`.
- `confirm()` y `alert()` están bloqueados: `confirm()` siempre contesta que no. Para confirmar, un `Notice` con los dos botones. Tampoco carga nada de fuera: ni imágenes, ni fuentes, ni mapas.
- Un botón dentro de una fila con `onRowClick` también abre la ficha: pon la acción en la ficha.

## 5. Textos, móvil y teclado
- El cliente compra un solo programa, el del integrador. En las pantallas no escribas Pimia, permisos, licencias ni quién paga; tampoco que eso es un módulo o una instancia. Lo mismo en los mensajes de error del servidor: al guardar se enseñan tal cual.
- De tú y con las palabras del negocio. El botón dice lo que hace: «Guardar pedido», no «Aceptar». Horas con `Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', … })`; dinero con `Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' })`.
- A 360 px, dos columnas a la vista; las demás, `secondary`. Cuatro pestañas de `CountTabs` con su número ya no caben: usa `Select`.
- Un estado se dice con texto, no solo con color. Un botón que solo lleva icono necesita `aria-label`.

## 6. Míralo antes de darlo por bueno
`"__KIT__/bin/preview-module.sh"`, desde la raíz del módulo y en segundo plano. Cuando diga «Listo», abre `http://127.0.0.1:7161/`. Enseña una copia hecha al arrancar: tras un cambio, párala y arráncala otra vez. Solo cabe una en este Mac: si ya hay otra, no la cierres ni cambies los puertos. Al acabar, para la tuya. Si no puedes abrir un navegador o la vista previa está ocupada, di en el PR que no has visto las pantallas y por qué: que compilen no dice cómo se ven.
1. A 360 y a 1200 px, y en oscuro (botón de arriba a la derecha): nada se corta ni hay que desplazarse de lado. Que casi todos los iconos del menú salgan como una cuadrícula no es un fallo.
2. Guarda vacío, guarda bien, recarga dentro de una ficha y pulsa Atrás. Recorre la lista y el formulario solo con el teclado.
3. Cambia de empresa y de persona, arriba y abajo del menú: cada una ve lo suyo. Una empresa sin datos de ejemplo enseña el vacío.
