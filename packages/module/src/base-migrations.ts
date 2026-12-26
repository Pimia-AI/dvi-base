import { sha256, type Migration } from './migrations'
/**
 * Las migraciones de las tablas propias de la base, con su propio historial (`base_migrations`, ver `migrations.ts`).
 * Van aquí, en el código, y no en una carpeta: así viajan dentro de `server.cjs` y la imagen del módulo no necesita
 * nada más. Las tablas llevan el prefijo `base_` y van en el esquema del módulo.
 *
 * Reglas para quien mantiene la base: una migración publicada no se cambia nunca (el checksum es el de este texto), se
 * numeran desde 1 sin huecos y son aditivas, porque una imagen anterior del módulo tiene que seguir lista sobre una
 * base ya actualizada.
 *
 * 0001, las claves de la entrada de clientes (`client-door.ts`). Cada clave abre una sola empresa de una instancia y de
 * ella solo se guarda su huella SHA-256. Las crea y las retira el operador con el rol propietario
 * (`node server.cjs client-key …`); el rol de ejecución solo las lee. Además de quitarle `INSERT` y `UPDATE` (lo hace el
 * migrador), la seguridad por filas solo tiene política de lectura: aunque un migrador anterior le vuelva a conceder
 * escribir en todas las tablas del esquema, el rol de ejecución no puede crear, cambiar ni borrar claves. El
 * propietario de la tabla no está sujeto a ella.
 *
 * 0002, quién llama con cada clave (`caller`) y si puede afirmar que un teléfono está verificado (`verifies_phone`). Las
 * claves que ya existían se quedan sin nombre y sin poder afirmarlo.
 */
const CLIENT_KEYS = `CREATE TABLE base_client_keys (
  key_hash bytea PRIMARY KEY CHECK (length(key_hash) = 32),
  tenant_id text NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 63),
  company_id text NOT NULL CHECK (length(company_id) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE base_client_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_client_keys_read ON base_client_keys FOR SELECT USING (true);
`

const CLIENT_KEY_CALLERS = `ALTER TABLE base_client_keys
  ADD COLUMN caller text CHECK (caller ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  ADD COLUMN verifies_phone boolean NOT NULL DEFAULT false;
`

const baseMigration = (version: number, name: string, sql: string): Migration =>
  ({ version, name, file: `base/${String(version).padStart(4, '0')}_${name}.sql`, sql, checksum: sha256(sql) })

export const BASE_MIGRATIONS: readonly Migration[] = Object.freeze([
  baseMigration(1, 'client_keys', CLIENT_KEYS),
  baseMigration(2, 'client_key_callers', CLIENT_KEY_CALLERS),
])
