import { startModule } from '@dvi-base/module'
import { handlers, manifest, routes } from './api'
import { clientDoor } from './client-queries'
/**
 * El arranque del módulo de ejemplo: `node server.cjs` en la imagen, o `node --import tsx src/server/main.ts` en
 * desarrollo. `node server.cjs migrate` aplica sus migraciones y `node server.cjs client-key …` gestiona las claves de
 * la entrada de clientes.
 */
startModule({ manifest, routes, handlers, clientDoor })
