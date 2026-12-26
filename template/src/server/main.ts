import { startModule } from '@dvi-base/module'
import { handlers, manifest, routes } from './api'
import { clientDoor } from './client-queries'
/**
 * El arranque del módulo: `node server.cjs` en la imagen. `node server.cjs migrate` aplica sus migraciones y, solo en
 * desarrollo, `node server.cjs seed` sus datos de ejemplo. `node server.cjs client-key …` gestiona las claves de la
 * entrada de clientes (`AGENTS.md` §2). No hace falta tocarlo.
 */
startModule({ manifest, routes, handlers, clientDoor })
