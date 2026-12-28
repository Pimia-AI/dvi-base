/**
 * `template/deploy/install.sh` con Docker de verdad: el compose de servidor de la plantilla, PostgreSQL y varias versiones
 * del módulo de ejemplo. Las imágenes llevan el bundle de producción y se distinguen en el commit, las migraciones y si
 * arrancan. Solo con DVI_CHECK_IMAGE=1, como la construcción de la imagen (`first-push.test.ts`).
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBundle } from '../packages/module/src/build'
import { REPO } from './helpers'

const enabled = process.env.DVI_CHECK_IMAGE === '1'
const PROJECT = `dvi-install-${process.pid}`
const work = mkdtempSync(join(tmpdir(), 'dvi-install-')), dir = join(work, PROJECT)
const images: string[] = []
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
after(() => {
  if (enabled) {
    spawnSync('docker', ['compose', '-p', PROJECT, '--project-directory', dir, 'down', '-v', '--remove-orphans'], { env: { ...process.env, DVI_IMAGE: 'none' } })
    if (images.length) spawnSync('docker', ['image', 'rm', '-f', ...images])
  }
  rmSync(work, { recursive: true, force: true })
})

const FIRST = { '0001_notes.sql': readFileSync(join(REPO, 'examples/notes/migrations/0001_notes.sql'), 'utf8') }
const PIN = { '0002_pin.sql': '-- dvi:additive\nALTER TABLE notes ADD COLUMN pinned boolean NOT NULL DEFAULT false;\n' }
const COLOR = { '0003_color.sql': '-- dvi:additive\nALTER TABLE notes ADD COLUMN color text;\n' }
const DROP = { '0004_drop.sql': 'ALTER TABLE notes DROP COLUMN body;\n' }
/** Una imagen del módulo de ejemplo. Con `broken`, las migraciones se aplican pero el servidor no arranca (sin pantallas). */
function image(context: string, digit: string, migrations: Record<string, string>, broken = false): string {
  rmSync(join(context, 'migrations'), { recursive: true, force: true })
  mkdirSync(join(context, 'migrations'))
  for (const [name, sql] of Object.entries(migrations)) writeFileSync(join(context, 'migrations', name), sql)
  const tag = `${PROJECT}:${digit}`, revision = digit.repeat(40)
  docker('build', '-q', '-t', tag, '--build-arg', `BUILD_REVISION=${revision}`, '--build-arg', `UI_DIR=${broken ? '/nowhere' : '/app/ui'}`, context)
  images.push(tag)
  return tag
}
const freePort = () => new Promise<number>(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) }) })

// En un servidor vacío PostgreSQL no está. Con un `docker` de mentira: la de verdad no lo prueba donde la imagen ya está.
test('install.sh: descarga PostgreSQL si falta, y nunca el módulo', () => {
  const folder = join(work, 'empty-server'), bin = join(work, 'bin'), calls = join(work, 'calls')
  mkdirSync(folder); mkdirSync(bin)
  cpSync(join(REPO, 'template/deploy/install.sh'), join(folder, 'install.sh'))
  writeFileSync(join(folder, 'compose.yaml'), ''); writeFileSync(join(folder, '.env'), 'MODULE_PORT=1\n')
  // Contesta la revisión de la imagen, dice que la versión no cambia la base y hace una copia que no está vacía.
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "$*" >>'${calls}'\ncase "$*" in\n  'image inspect'*) echo ${'a'.repeat(40)} ;;\n  inspect*RestartCount*) echo 9 ;;\n  inspect*) exit 1 ;;\n  *--plan*) echo '{"step":"migrations","status":"ok","pending":[]}' ;;\n  *pg_dump*) echo copia ;;\nesac\n`, { mode: 0o755 })
  const result = spawnSync('bash', [join(folder, 'install.sh'), 'modulo:v1'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  assert.equal(result.status, 4, result.stdout + result.stderr) // el módulo de mentira no responde
  const ups = readFileSync(calls, 'utf8').split('\n').filter(call => / up /.test(call))
  assert.equal(ups.length, 2, ups.join('\n'))
  assert.match(ups[0], /--pull missing postgres$/)
  assert.match(ups[1], /--pull never$/)
})

// Con un `flock` de mentira que lo encuentra cogido (en macOS no viene): la segunda instalación no llega a llamar a Docker.
test('install.sh: con otra instalación en marcha en la carpeta, para sin tocar nada', () => {
  const folder = join(work, 'busy-server'), bin = join(work, 'busy-bin'), calls = join(work, 'busy-calls')
  mkdirSync(folder); mkdirSync(bin)
  cpSync(join(REPO, 'template/deploy/install.sh'), join(folder, 'install.sh'))
  writeFileSync(join(folder, 'compose.yaml'), ''); writeFileSync(join(folder, '.env'), 'MODULE_PORT=1\n')
  writeFileSync(join(bin, 'flock'), '#!/bin/sh\n[ "$*" = "-n 9" ] && [ -e /dev/fd/9 ] && exit 1\n', { mode: 0o755 })
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "$*" >>'${calls}'\n`, { mode: 0o755 })
  const result = spawnSync('bash', [join(folder, 'install.sh'), 'modulo:v1'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  assert.equal(result.status, 1); assert.match(result.stderr, /Ya hay otra instalación en marcha/)
  assert.throws(() => readFileSync(calls), /ENOENT/)
})

test('install.sh: instala, vuelve atrás sin perder datos, avisa antes si no se puede y se recupera de lo que no arranca', { skip: !enabled, timeout: 600_000 }, async () => {
  const context = join(work, 'image'), port = await freePort()
  mkdirSync(context); mkdirSync(dir)
  execFileSync('npm', ['run', '-s', 'build:ui', '--workspace', '@dvi-base/example-notes'], { cwd: REPO, stdio: 'pipe' })
  cpSync(join(REPO, 'examples/notes/dist/ui'), join(context, 'ui'), { recursive: true })
  await buildBundle(join(REPO, 'examples/notes/src/server/main.ts'), join(context, 'server.cjs'), 'production')
  const from = /^FROM (node:\S+) AS node24$/m.exec(readFileSync(join(REPO, 'template/Dockerfile'), 'utf8'))![1]
  writeFileSync(join(context, 'Dockerfile'), `FROM ${from}\nWORKDIR /app\nCOPY . .\nARG BUILD_REVISION UI_DIR\nENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 MIGRATIONS_DIR=/app/migrations UI_DIR=$UI_DIR BUILD_REVISION=$BUILD_REVISION\nLABEL org.opencontainers.image.revision=$BUILD_REVISION\nUSER node\nCMD ["node", "server.cjs"]\n`)
  const one = image(context, '1', FIRST), two = image(context, '2', { ...FIRST, ...PIN }), three = image(context, '3', { ...FIRST, ...PIN, ...COLOR, ...DROP })
  const brokenAdditive = image(context, '4', { ...FIRST, ...PIN, ...COLOR }, true), brokenDrop = image(context, '5', { ...FIRST, ...PIN, ...COLOR, ...DROP }, true)

  // La carpeta del servidor: lo que dice compose.server.yaml.
  writeFileSync(join(dir, 'compose.yaml'), readFileSync(join(REPO, 'template/deploy/compose.server.yaml'), 'utf8').replaceAll('__SCHEMA__', 'notes'))
  cpSync(join(REPO, 'packages/module/assets/postgres-init.sh'), join(dir, 'postgres-init.sh'))
  cpSync(join(REPO, 'template/deploy/install.sh'), join(dir, 'install.sh'))
  writeFileSync(join(dir, '.env'), `DVI_POSTGRES_PASSWORD=a\nDVI_OWNER_PASSWORD=b\nDVI_RUNTIME_PASSWORD=c\nPIMIA_BASE_URL=https://pimia.test.invalid\nPIMIA_TENANT_ID=demo\nPIMIA_HOST_ORIGINS=https://panel.test.invalid\nMODULE_PORT=${port}\n`)
  const install = (code: number, ...args: string[]) => {
    const result = spawnSync('bash', [join(dir, 'install.sh'), ...args], { encoding: 'utf8', cwd: work })
    const output = `${result.stdout}${result.stderr}`
    assert.equal(result.status, code, `install.sh ${args.join(' ')}:\n${output}`)
    return output
  }
  const sql = (text: string, db = 'notes') => docker('exec', `${PROJECT}-postgres-1`, 'psql', '-U', 'dvi_admin', '-d', db, '-tAc', text).trim()
  const addNote = (id: number) => sql(`SET ROLE notes_runtime; INSERT INTO notes.notes (tenant_id, company_id, id, title, body, created_by) VALUES ('t', '1', '00000000-0000-4000-8000-00000000000${id}', 'Nota ${id}', 'texto', '1')`)
  const notes = () => sql('SELECT count(*) FROM notes.notes')
  // Sin reutilizar la conexión: entre una versión y otra, el contenedor es otro.
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { connection: 'close' } })
  const running = async () => {
    const version = await (await get('/api/version')).json() as { commit: string }
    assert.equal((await get('/readyz')).status, 200)
    const identity = await (await get('/.well-known/pimia-module')).json() as { commit: string }
    assert.equal(identity.commit, version.commit)
    return version.commit[0]
  }
  const container = () => docker('inspect', '--format', '{{.Id}} {{.State.StartedAt}}', `${PROJECT}-module-1`)
  const backups = () => readdirSync(join(dir, 'backups')).length

  install(2); install(2, `${PROJECT}:no-existe`); install(2, one, '--otra')
  install(0, one); addNote(1)
  assert.equal(await running(), '1')

  // Con la marca: avanza, vuelve y avanza, y lo escrito en cada una sigue.
  assert.match(install(0, two), /0002_pin[^]*Para volver a la anterior: bash install\.sh \S+:1/); addNote(2)
  assert.match(install(0, one), /no cambia la base de datos/); assert.equal(await running(), '1'); addNote(3)
  install(0, two); assert.equal(await running(), '2'); assert.equal(notes(), '3')

  // Una que no arranca: sigue la anterior, sin restaurar nada.
  assert.match(install(1, brokenAdditive), /siguen aplicadas[^]*Sigue instalada la anterior[^]*No se ha perdido nada/)
  assert.equal(await running(), '2'); assert.equal(notes(), '3')

  // Su migración queda aplicada: una versión que no la lleva ya no vale, y se dice sin tocar nada.
  assert.match(install(1, image(context, '6', { ...FIRST, ...PIN, '0003_other.sql': 'SELECT 1;' })), /La base tiene la migración 3 \(color\)/)

  // Sin la marca: lo dice antes de tocar nada.
  const before = container(), copies = backups()
  assert.match(install(3, three), /no se podrá volver[^]*0004_drop[^]*No se ha cambiado nada/)
  assert.equal(container(), before); assert.equal(backups(), copies)

  // Aceptada, si no arranca se recupera con la copia; la base estropeada no se borra.
  assert.match(install(1, brokenDrop, '--no-way-back'), /Copia restaurada[^]*Sigue instalada la anterior/)
  assert.equal(await running(), '2'); assert.equal(notes(), '3')
  assert.equal(sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'notes\\_replaced\\_%'"), '1')
  // Los permisos vuelven con la copia: el rol de ejecución escribe y nadie más se conecta.
  addNote(4); assert.equal(sql("SELECT has_database_privilege('public', 'notes', 'CONNECT')"), 'f')

  // Aceptada y arranca. La anterior ya no vale con esa base, y se vuelve con la copia.
  const done = install(0, three, '--no-way-back'), copy = /--restore (\S+\.dump)/.exec(done)![1]
  assert.equal(await running(), '3')
  assert.match(install(1, two), /No se ha cambiado nada\. La base tiene la migración 4/); assert.equal(await running(), '3')
  // Una copia que no se puede leer: sigue lo que había.
  writeFileSync(join(work, 'rota.dump'), 'no es una copia')
  assert.match(install(1, two, '--restore', join(work, 'rota.dump')), /No se pudo restaurar\. Sigue la versión que había/); assert.equal(await running(), '3')
  install(0, two, '--restore', copy)
  assert.equal(await running(), '2'); assert.equal(notes(), '4'); assert.equal(sql("SELECT body FROM notes.notes LIMIT 1"), 'texto')
})
