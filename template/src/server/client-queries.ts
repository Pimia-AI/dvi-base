import type { ClientDoor } from '@dvi-base/module'
import { manifest } from './api'
/**
 * Lo que los clientes del negocio pueden preguntar a este módulo desde su asistente (hoy, Muse, por su conector). La
 * base pone la entrada (`POST /mcp`), comprueba la clave de la empresa, decide quién pregunta y hace
 * cumplir para quién es cada consulta; aquí solo se declaran las consultas y, si las hay, las operaciones (`operations`,
 * lo que un cliente puede hacer, siempre en dos pasos). Cómo se añaden: `AGENTS.md` §4.
 *
 * La de ejemplo no dice nada del negocio, a propósito: cámbiala por las tuyas. Sin ninguna, `/mcp` no existe.
 */
export const clientDoor: ClientDoor = {
  queries: [
    {
      name: `${manifest.schema}_status`,
      audience: 'anyone',
      description: 'Whether this app of the business is connected. It is the example of the template and has no information about the business yet: do not use it for opening hours, prices or bookings.',
      run: async () => ({ app: manifest.name, connected: true, business_information: false }),
    },
  ],
}
