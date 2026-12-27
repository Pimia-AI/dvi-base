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
 *
 * 0003, lo que un cliente ha preparado y confirmado hablando con un agente (`client-operations.ts`). Es la única tabla de
 * la base que escribe el rol de ejecución, y la única en la que puede borrar (`BASE_RUNTIME_TABLES`): son datos de paso,
 * con lo que dijo el cliente, y se van a las 2 horas o, ya confirmados y vacíos, al día. Del cliente solo queda la huella
 * de su teléfono y su conversación. El índice único es la regla: una propuesta viva por cliente y conversación.
 *
 * 0004, el turno en que el cliente contesta a una propuesta (`answer_turn_id`): el primero distinto del que la preparó.
 * Vacío, ese turno no ha llegado todavía. En cualquier otro posterior, la propuesta sin confirmar se borra.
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

const CLIENT_PROPOSALS = `CREATE TABLE base_client_proposals (
  tenant_id text NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 63),
  company_id text NOT NULL CHECK (length(company_id) BETWEEN 1 AND 64),
  id text NOT NULL CHECK (id ~ '^prp_[0-9a-f]{24}$'),
  owner_hash bytea NOT NULL CHECK (length(owner_hash) = 32),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,47}$'),
  args jsonb,
  terms text,
  terms_data jsonb,
  turn_id text NOT NULL,
  turn_attempt integer NOT NULL CHECK (turn_attempt > 0),
  prepared_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  result jsonb,
  PRIMARY KEY (tenant_id, company_id, id),
  CHECK ((confirmed_at IS NULL) = (result IS NULL)),
  CHECK ((confirmed_at IS NULL) = (args IS NOT NULL AND terms IS NOT NULL))
);
CREATE UNIQUE INDEX base_client_proposals_live ON base_client_proposals (tenant_id, company_id, owner_hash) WHERE confirmed_at IS NULL;
CREATE INDEX base_client_proposals_owner ON base_client_proposals (tenant_id, company_id, owner_hash);
CREATE INDEX base_client_proposals_expiry ON base_client_proposals (expires_at);
`

const CLIENT_PROPOSAL_ANSWER_TURN = `ALTER TABLE base_client_proposals ADD COLUMN answer_turn_id text;
`

const baseMigration = (version: number, name: string, sql: string): Migration =>
  ({ version, name, file: `base/${String(version).padStart(4, '0')}_${name}.sql`, sql, checksum: sha256(sql) })

export const BASE_MIGRATIONS: readonly Migration[] = Object.freeze([
  baseMigration(1, 'client_keys', CLIENT_KEYS),
  baseMigration(2, 'client_key_callers', CLIENT_KEY_CALLERS),
  baseMigration(3, 'client_proposals', CLIENT_PROPOSALS),
  baseMigration(4, 'client_proposal_answer_turn', CLIENT_PROPOSAL_ANSWER_TURN),
])
