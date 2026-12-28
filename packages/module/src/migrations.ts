import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
/**
 * Las migraciones del módulo, con historial aplicado. En vet no había ejecutor: se aplicaban a mano con `psql -1`
 * (inventario §1.2). Reglas:
 *
 * - Ficheros `migrations/<version>_<name>.sql`: `version` de cuatro cifras, desde `0001` y sin huecos; `nombre` en
 *   minúsculas, cifras, `_` o `-`. Cualquier otro `.sql` en la carpeta es un error, no se ignora.
 * - Cada migración va en su propia transacción (la abre el migrador: el fichero no puede llevar `BEGIN`, `COMMIT` ni
 *   `ROLLBACK`), con `search_path` en el esquema del módulo. Si falla, se deshace entera y no se aplica ninguna más.
 * - El historial es `<schema>.migrations (version, name, checksum, applied_at, duration_ms)`. El checksum es el
 *   SHA-256 de los bytes del fichero: si una migración ya aplicada cambia, el migrador para y `/readyz` dice que no.
 * - Un cerrojo consultivo por esquema: dos procesos que migran a la vez no aplican nada dos veces.
 * - Lo aplica el rol propietario. Al terminar, el rol de ejecución recibe `USAGE` en el esquema, `SELECT, INSERT,
 *   UPDATE` en sus tablas y solo `SELECT` en el historial. Nunca `DELETE` en las del módulo, ni DDL.
 *
 * Las tablas propias de la base (`base_…`, en el mismo esquema) llevan **su propio historial**, `base_migrations`, con
 * la misma forma, y así las del módulo se siguen numerando desde `0001`. Solo se aplican si quien migra las pasa
 * (`baseMigrations`; hoy, cuando el módulo tiene entrada de clientes), con el mismo cerrojo y antes que las del módulo.
 * Las escribe quien mantiene la base y son siempre aditivas: una versión anterior tolera las que no conoce, para poder
 * volver atrás. Con ellas, el rol de ejecución solo lee las tablas `base_…`: se le quitan `INSERT` y `UPDATE`, y además
 * llevan seguridad por filas con solo política de lectura, que sigue valiendo si un migrador anterior se los devuelve. La
 * excepción son las de `BASE_RUNTIME_TABLES`, que escribe y limpia él.
 *
 * **Volver a la imagen anterior.** Una migración del módulo que solo añade lleva la marca `-- dvi:additive` en una línea de
 * su cabecera, y la marca se guarda en el historial (`additive`). Una versión anterior tolera las migraciones que no conoce
 * si todas llevan la marca: arranca y trabaja como si no estuvieran. Con una sin marca, para, como siempre. La marca se
 * rechaza si el fichero hace algo más que añadir (`additiveProblem`); eso evita el error evidente, no demuestra que la
 * versión anterior funcione: se comprueba pasando sus pruebas sobre las tablas nuevas.
 */
export interface Migration { version: number; name: string; file: string; sql: string; checksum: string;
  /** Lleva la marca `-- dvi:additive`: la versión anterior del módulo puede seguir trabajando con ella aplicada. */
  additive?: boolean }
export interface AppliedMigration { version: number; name: string; checksum: string; additive?: boolean }
export interface HistoryResult { applied: { version: number; name: string; ms: number }[]; alreadyApplied: number }
/** Lo aplicado en el historial del módulo y, si se pasaron, en el de la base (`base`). */
export interface MigrateResult extends HistoryResult { base?: HistoryResult }
export class MigrationError extends Error {
  constructor(readonly reason: 'directory' | 'name' | 'order' | 'transaction' | 'syntax' | 'mark' | 'checksum' | 'unknown' | 'failed', message: string, readonly version?: number,
    /** De qué historial es la migración: el del módulo o el de la base. */
    readonly history: 'module' | 'base' = 'module') { super(message) }
}
/** El historial de las tablas propias de la base, aparte del del módulo (`migrations`). */
export const BASE_HISTORY = 'base_migrations'
/** Las tablas de la base que escribe el rol de ejecución, y en las que además borra: datos de paso que caducan solos. */
export const BASE_RUNTIME_TABLES: readonly string[] = ['base_client_proposals']
/** Las dos tablas de historial: nombres fijos, nunca datos de fuera. */
type HistoryTable = 'migrations' | typeof BASE_HISTORY

const FILE_NAME = /^(\d{4})_([a-z0-9][a-z0-9_-]{0,62})\.sql$/

/**
 * Las sentencias de primer nivel de un fichero SQL, con las reglas léxicas de PostgreSQL (con
 * `standard_conforming_strings`, que el migrador fija): un `COMMIT` dentro de una función, un comentario, una cadena o
 * un identificador no es una sentencia del fichero. De cada una, `text` es el trozo original (lo que se ejecuta) y
 * `words`, lo que queda sin comentarios, cadenas ni cuerpos, en mayúsculas y con los espacios reducidos (lo que se
 * comprueba).
 *
 * Los límites, como los pone PostgreSQL:
 * - un identificador sin comillas o un número se lee entero, con sus `$` (`a$$$` es un identificador, no el
 *   principio de un cuerpo): un `$etiqueta$` solo empieza donde no sigue a un carácter de identificador;
 * - `$1` es un parámetro, no una etiqueta (las etiquetas no empiezan por cifra);
 * - `E'…'` admite escapes con `\`; las demás cadenas, no;
 * - los comentarios de bloque se anidan, y los de línea acaban en LF, CR o CRLF;
 * - lo que se abre y no se cierra (comentario de bloque, cadena, identificador entre comillas, cuerpo `$…$`) es un
 *   error léxico: lanza `SqlLexicalError` y no se ejecuta nada.
 *
 * Ante la duda, se lee lo que hace visible una sentencia, nunca lo que la esconde. Y el migrador ejecuta cada trozo
 * por separado con el protocolo extendido, que no admite dos órdenes en una petición: si este análisis se equivocara
 * al partir, PostgreSQL rechazaría el trozo dentro de la transacción en vez de ejecutar un `COMMIT` escondido.
 */
export class SqlLexicalError extends Error {}

export function splitStatements(sql: string): { text: string; words: string }[] {
  const statements: { text: string; words: string }[] = []
  let words = '', start = 0, i = 0
  const n = sql.length
  const identifierChar = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9_$\u0080-\uffff]/.test(ch)
  const close = (end: number) => { statements.push({ text: sql.slice(start, end), words }); words = ''; start = end + 1 }
  while (i < n) {
    const c = sql[i], next = sql[i + 1]
    if (c === '-' && next === '-') { while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++; words += ' '; continue }
    if (c === '/' && next === '*') {
      let depth = 1; i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 } else i++
      }
      if (depth > 0) throw new SqlLexicalError('un comentario de bloque sin cerrar')
      words += ' '; continue
    }
    // Identificador o palabra clave sin comillas, o número: entero, con sus `$` y sus cifras.
    if (/[A-Za-z_\u0080-\uffff0-9]/.test(c)) {
      let end = i + 1
      while (identifierChar(sql[end])) end++
      const word = sql.slice(i, end)
      i = end
      // `E'…'` (cadena con escapes): la `E` pegada a la comilla.
      if ((word === 'E' || word === 'e') && sql[i] === "'") { i = skipString(sql, i, true); words += " E'' "; continue }
      words += word; continue
    }
    if (c === "'") { i = skipString(sql, i, false); words += " '' "; continue }
    if (c === '"') {
      let closed = false
      i++
      while (i < n) { if (sql[i] === '"') { if (sql[i + 1] === '"') { i += 2; continue } i++; closed = true; break } i++ }
      if (!closed) throw new SqlLexicalError('un identificador entre comillas sin cerrar')
      words += ' "" '; continue
    }
    if (c === '$') {
      // Aquí nunca se llega pegado a un identificador o un número: los consume la rama de arriba.
      const tag = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(sql.slice(i))
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length)
        if (end === -1) throw new SqlLexicalError(`un cuerpo ${tag[0]} sin cerrar`)
        i = end + tag[0].length
        words += ' $$ '; continue
      }
    }
    if (c === ';') { close(i); i++; continue }
    words += c; i++
  }
  close(n)
  return statements
    .map(statement => ({ text: statement.text, words: statement.words.replace(/\s+/g, ' ').trim().toUpperCase() }))
    .filter(statement => statement.words)
}
/** Una cadena desde su comilla de apertura; devuelve la posición tras la de cierre. `''` es una comilla dentro. */
function skipString(sql: string, open: number, escapes: boolean): number {
  let i = open + 1
  while (i < sql.length) {
    if (escapes && sql[i] === '\\') { i += 2; continue }
    if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue } return i + 1 }
    i++
  }
  throw new SqlLexicalError('una cadena sin cerrar')
}
/** `queryMode: 'extended'` existe en `pg` 8.16 (`lib/query.js`), pero no en sus tipos. */
const extended = (text: string) => ({ text, queryMode: 'extended' }) as unknown as pg.QueryConfig

/** Lo comprobable de cada sentencia de primer nivel (`splitStatements`). */
export const topLevelStatements = (sql: string): string[] => splitStatements(sql).map(statement => statement.words)
/** Control de transacciones en cualquiera de sus formas (`COMMIT WORK`, `END TRANSACTION`, `ABORT`, `SAVEPOINT`…). */
const TRANSACTION_CONTROL = /^(BEGIN|COMMIT|ROLLBACK|END|ABORT|START TRANSACTION|SAVEPOINT|RELEASE|PREPARE TRANSACTION)\b/
export function hasTransactionControl(sql: string): boolean {
  return topLevelStatements(sql).some(statement => TRANSACTION_CONTROL.test(statement))
}
/** La marca de una migración que solo añade: `-- dvi:additive`, sola en su línea y antes de la primera sentencia. */
function readAdditiveMark(file: string, version: number, sql: string): boolean {
  let marked = false
  for (const line of sql.split(/\r\n|\r|\n/)) {
    if (line.trim() && !line.trimStart().startsWith('--')) break
    const mark = /^\s*--\s*dvi:(.*)$/i.exec(line)
    if (!mark) continue
    if (mark[1].trim() !== 'additive') throw new MigrationError('mark', `${file}: marca no válida «dvi:${mark[1].trim()}» (solo existe «-- dvi:additive»)`, version)
    marked = true
  }
  return marked
}
/** Un nombre de tabla de `words`, sin esquema. Entre comillas no se lee: vacío, y nunca coincide con otra. */
const tableName = (word: string) => word.includes('"') ? '' : word.split('.').at(-1)!
/** Las acciones de un `ALTER TABLE`, partidas por las comas que no van entre paréntesis. */
function splitActions(words: string): string[] {
  const actions = ['']
  let depth = 0
  for (const c of words) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) actions.push('')
    else actions[actions.length - 1] += c
  }
  return actions.map(action => action.trim())
}
/** Una columna nueva en una tabla que ya existe, con la que siguen valiendo las altas de quien no la conoce. */
function isHarmlessColumn(action: string): boolean {
  if (!/^ADD /.test(action) || /^ADD (CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)\b/.test(action)) return false
  const filled = /\b(DEFAULT|GENERATED)\b/.test(action)
  if (/\b(NOT NULL|PRIMARY KEY)\b/.test(action) && !filled) return false
  // Con valor por defecto y única, la segunda alta de la versión anterior chocaría con la primera.
  return !(/\bUNIQUE\b/.test(action) && /\bDEFAULT\b/.test(action))
}
/**
 * Qué impide que una migración se marque como «solo añade», o `null`. En las tablas que crea ella misma puede hacer lo que
 * quiera, menos borrar; en las que ya había, solo añadir columnas que la versión anterior no tenga que rellenar e índices que no sean
 * únicos. Lo que no se sabe leer (un `DO`, un nombre entre comillas) no se admite.
 */
export function additiveProblem(sql: string): string | null {
  const created = new Set<string>()
  for (const words of topLevelStatements(sql)) {
    const table = /^CREATE (?:UNLOGGED )?TABLE (?!IF NOT EXISTS\b)([^\s(]+)/.exec(words)
    if (table) { created.add(tableName(table[1])); created.delete(''); continue }
    if (/^CREATE (?:UNLOGGED )?TABLE /.test(words) || /^CREATE INDEX /.test(words) || /^COMMENT ON /.test(words) || /^GRANT /.test(words)) continue
    if (/^CREATE (FUNCTION|PROCEDURE|SEQUENCE|TYPE|DOMAIN|VIEW|MATERIALIZED VIEW) /.test(words)) continue
    const target = /^(?:CREATE UNIQUE INDEX .*?\bON(?: ONLY)?|CREATE TRIGGER .*?\bON|CREATE POLICY .*?\bON|INSERT INTO|UPDATE(?: ONLY)?|ALTER TABLE(?: IF EXISTS)?(?: ONLY)?) ([^\s(]+)(.*)$/.exec(words)
    if (target && created.has(tableName(target[1]))) continue
    if (target && words.startsWith('ALTER TABLE ') && splitActions(target[2]).every(isHarmlessColumn)) continue
    return words.length > 120 ? `${words.slice(0, 117)}…` : words
  }
  return null
}
/** Lo que se comprueba de cada migración antes de ejecutar nada: que se pueda leer entera, que no controle la transacción y que, si dice que solo añade, sea así. */
function checkMigrationSql(file: string, version: number, sql: string): boolean {
  let control: boolean
  try { control = hasTransactionControl(sql) } catch (error) {
    if (error instanceof SqlLexicalError) throw new MigrationError('syntax', `${file}: ${error.message}; no se ejecuta nada`, version)
    throw error
  }
  if (control) throw transactionError(file, version)
  const additive = readAdditiveMark(file, version, sql), problem = additive ? additiveProblem(sql) : null
  if (problem) throw new MigrationError('mark', `${file}: lleva la marca «dvi:additive» y hace algo más que añadir: ${problem}. Quita la marca (no habrá vuelta atrás a la versión anterior) o cambia la migración`, version)
  return additive
}
const transactionError = (file: string, version: number) =>
  new MigrationError('transaction', `${file}: la transacción la abre y la cierra el migrador; quita BEGIN, COMMIT, ROLLBACK, END, ABORT, SAVEPOINT y similares`, version)
export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

/** Lee y valida la carpeta. Una carpeta vacía es válida (un módulo recién creado). */
export function readMigrations(dir: string): Migration[] {
  let names: string[]
  try {
    if (!statSync(dir).isDirectory()) throw new Error()
    names = readdirSync(dir).filter(name => name.endsWith('.sql')).sort()
  } catch {
    throw new MigrationError('directory', 'No existe la carpeta de migraciones')
  }
  const migrations = names.map(file => {
    const match = FILE_NAME.exec(file)
    if (!match) throw new MigrationError('name', `Nombre de migración no válido: ${file} (se espera 0001_nombre.sql)`)
    const bytes = readFileSync(join(dir, file))
    const sql = bytes.toString('utf8')
    const version = Number(match[1])
    const additive = checkMigrationSql(file, version, sql)
    return { version, name: match[2], file, sql, checksum: sha256(bytes), additive }
  })
  migrations.forEach((m, index) => {
    if (m.version !== index + 1) throw new MigrationError('order', `Las versiones van de 0001 en adelante sin huecos ni repetidas: falla ${m.file}`, m.version)
  })
  return migrations
}

const ident = (client: pg.ClientBase, name: string) => client.escapeIdentifier(name)

/** El historial tal cual, en orden: el del módulo o, con `BASE_HISTORY`, el de la base. `null` si el esquema o la tabla aún no existen. */
export async function readApplied(client: pg.ClientBase, schema: string, table: HistoryTable = 'migrations'): Promise<AppliedMigration[] | null> {
  const qualified = `${ident(client, schema)}.${table}`
  const exists = await client.query<{ table_ref: string | null }>('SELECT to_regclass($1) AS table_ref', [qualified])
  if (!exists.rows[0].table_ref) return null
  // `additive` por JSON: el historial que dejó una base anterior no tiene la columna.
  const { rows } = await client.query<AppliedMigration>(`SELECT version, name, checksum, coalesce((to_jsonb(history)->>'additive')::boolean, false) AS additive FROM ${qualified} AS history ORDER BY version`)
  return rows
}

/**
 * Lo aplicado es un prefijo exacto de lo que hay en la carpeta: mismas versiones, nombres y checksums. Detrás puede llevar
 * las de una versión más nueva, si todas están marcadas como «solo añade»: así se puede volver a la imagen anterior.
 */
export function checkHistory(applied: readonly AppliedMigration[], migrations: readonly Migration[]): void {
  applied.forEach((row, index) => {
    const expected = migrations[index]
    if (!expected && row.additive === true && row.version === index + 1) return
    if (row.version !== index + 1 || !expected || expected.version !== row.version || expected.name !== row.name) {
      throw new MigrationError('unknown', `La base tiene la migración ${row.version} (${row.name}) y la carpeta no${expected ? '' : ', y no está marcada como «solo añade» (dvi:additive)'}`, row.version)
    }
    if (expected.checksum !== row.checksum) {
      throw new MigrationError('checksum', `La migración ${expected.file} cambió después de aplicarse (checksum distinto)`, row.version)
    }
  })
}

export interface MigrateOptions {
  /** Conexión del rol propietario: aplica el DDL. */
  ownerUrl: string
  /** Nombre del rol de ejecución, al que se conceden los permisos. */
  runtimeRole: string
  schema: string
  migrations: readonly Migration[]
  /** Las migraciones de la base (`BASE_MIGRATIONS`), con su propio historial. Sin ellas, la base no toca nada suyo. */
  baseMigrations?: readonly Migration[]
}

export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const client = new pg.Client({ connectionString: options.ownerUrl, application_name: 'module-migrate' })
  client.on('error', () => {})
  await client.connect()
  const schema = ident(client, options.schema)
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [`dvi-base:migrations:${options.schema}`])
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`)
    let base: HistoryResult | undefined
    if (options.baseMigrations) {
      try { base = await applyHistory(client, options.schema, BASE_HISTORY, options.baseMigrations, true) } catch (error) {
        if (error instanceof MigrationError) throw new MigrationError(error.reason, `Migraciones de la base: ${error.message}`, error.version, 'base')
        throw error
      }
    }
    const result: MigrateResult = await applyHistory(client, options.schema, 'migrations', options.migrations, false)
    if (base) result.base = base
    const role = ident(client, options.runtimeRole)
    await client.query('BEGIN')
    await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`)
    await client.query(`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`)
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`)
    await client.query(`REVOKE INSERT, UPDATE ON ${schema}.migrations FROM ${role}`)
    if (options.baseMigrations) {
      // Las tablas de la base (su historial y las que creen sus migraciones): el rol de ejecución solo las lee, salvo las de paso.
      const { rows } = await client.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'base\\_%' ORDER BY 1`, [options.schema])
      for (const { name } of rows) {
        const table = `${schema}.${ident(client, name)}`
        await client.query(BASE_RUNTIME_TABLES.includes(name) ? `GRANT DELETE ON ${table} TO ${role}` : `REVOKE INSERT, UPDATE ON ${table} FROM ${role}`)
      }
    }
    await client.query('COMMIT')
    return result
  } finally {
    await client.query('SELECT pg_advisory_unlock_all()').catch(() => {})
    await client.end().catch(() => {})
  }
}

/**
 * Aplica lo pendiente de un historial (`migrations` o `base_migrations`), cada migración en su transacción. Con
 * `newerAllowed` (el de la base), lo aplicado puede llevar al final migraciones que esta versión no conoce, las de una
 * base más nueva: se dejan como están.
 */
async function applyHistory(client: pg.Client, schemaName: string, table: HistoryTable, migrations: readonly Migration[], newerAllowed: boolean): Promise<HistoryResult> {
  const schema = ident(client, schemaName), history = `${schema}.${table}`
  await client.query(`CREATE TABLE IF NOT EXISTS ${history} (
      version integer PRIMARY KEY CHECK (version > 0),
      name text NOT NULL CHECK (length(name) BETWEEN 1 AND 63),
      checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now(),
      duration_ms integer NOT NULL CHECK (duration_ms >= 0))`)
  // Con valor por defecto: el migrador de una base anterior sigue escribiendo su fila sin conocerla.
  if (table === 'migrations') await client.query(`ALTER TABLE ${history} ADD COLUMN IF NOT EXISTS additive boolean NOT NULL DEFAULT false`)
  if (table === BASE_HISTORY) {
    // Como las tablas de la base: solo política de lectura, para que el rol de ejecución no la escriba aunque un migrador
    // anterior (que concede INSERT y UPDATE en todo el esquema) vuelva a pasar. El propietario no está sujeto a ella.
    await client.query(`ALTER TABLE ${history} ENABLE ROW LEVEL SECURITY`)
    const policy = await client.query('SELECT 1 FROM pg_policies WHERE schemaname = $1 AND tablename = $2', [schemaName, table])
    if (!policy.rowCount) await client.query(`CREATE POLICY base_migrations_read ON ${history} FOR SELECT USING (true)`)
  }
  const applied = (await readApplied(client, schemaName, table)) ?? []
  checkHistory(newerAllowed ? applied.slice(0, migrations.length) : applied, migrations)
  const result: HistoryResult = { applied: [], alreadyApplied: applied.length }
  const pending = migrations.slice(applied.length)
  // Otra vez aquí: `migrate` puede recibir migraciones que no pasaron por `readMigrations`.
  const additive = new Map(pending.map(migration => [migration.version, checkMigrationSql(migration.file, migration.version, migration.sql)]))
  for (const migration of pending) {
    const start = Date.now()
    let transaction = ''
    try {
      await client.query('BEGIN')
      await client.query(`SET LOCAL search_path TO ${schema}`)
      // Las cadenas, como las lee el análisis de sentencias: `\` solo escapa en `E'…'`.
      await client.query('SET LOCAL standard_conforming_strings = on')
      transaction = String((await client.query<{ id: string }>('SELECT txid_current()::text AS id')).rows[0].id)
      // Una sentencia por petición, con el protocolo extendido: PostgreSQL rechaza un trozo que lleve dos órdenes.
      for (const statement of splitStatements(migration.sql)) await client.query(extended(statement.text))
      // Si la migración cerró la transacción por su cuenta (algo que el filtro no vio), lo hecho ya no se puede deshacer.
      const still = (await client.query<{ id: string | null }>('SELECT txid_current_if_assigned()::text AS id')).rows[0].id
      if (still !== transaction) throw new MigrationError('failed', `La migración ${migration.file} cerró la transacción del migrador: puede haber quedado aplicada en parte y no está en el historial. Revisa la base a mano`, migration.version)
      const ms = Date.now() - start
      const row = [migration.version, migration.name, migration.checksum, ms]
      if (table === 'migrations') await client.query(`INSERT INTO ${history}(version, name, checksum, duration_ms, additive) VALUES ($1, $2, $3, $4, $5)`, [...row, additive.get(migration.version)])
      else await client.query(`INSERT INTO ${history}(version, name, checksum, duration_ms) VALUES ($1, $2, $3, $4)`, row)
      await client.query('COMMIT')
      result.applied.push({ version: migration.version, name: migration.name, ms })
    } catch (error) {
      if (error instanceof MigrationError) { await client.query('ROLLBACK').catch(() => {}); throw error }
      // Solo se dice «se deshizo» si la transacción del migrador seguía abierta (abortada) al fallar.
      const intact = transaction !== '' && await client.query('SELECT 1').then(() => false, () => true)
      await client.query('ROLLBACK').catch(() => {})
      const detail = error instanceof Error ? error.message : 'error desconocido'
      throw new MigrationError('failed', intact
        ? `La migración ${migration.file} falló y se deshizo: ${detail}`
        : `La migración ${migration.file} falló fuera de la transacción del migrador: puede haber quedado aplicada en parte y no está en el historial. Revisa la base a mano: ${detail}`, migration.version)
    }
  }
  return result
}

export interface MigrationPlan {
  /** Lo que aplicaría esta versión, en orden. */
  pending: Migration[]
  /** Lo aplicado que esta versión no conoce: está marcado como «solo añade», así que puede trabajar con ello. */
  newer: AppliedMigration[]
  alreadyApplied: number
}
/**
 * Qué haría `migrate`, sin hacerlo: en una transacción de solo lectura y con el rol de ejecución. Si el historial no casa
 * con la carpeta, el mismo error que daría migrar.
 */
export async function planMigrations(options: { databaseUrl: string; schema: string; migrations: readonly Migration[] }): Promise<MigrationPlan> {
  const client = new pg.Client({ connectionString: options.databaseUrl, application_name: 'module-migrate-plan' })
  client.on('error', () => {})
  await client.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const applied = (await readApplied(client, options.schema)) ?? []
    checkHistory(applied, options.migrations)
    return { pending: options.migrations.slice(applied.length), newer: applied.slice(options.migrations.length), alreadyApplied: applied.length }
  } finally {
    await client.end().catch(() => {})
  }
}
