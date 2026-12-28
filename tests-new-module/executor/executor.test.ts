/**
 * `executor/install.sh` en un servidor de verdad: Ubuntu 24.04 con systemd y su propio Docker (dentro de un contenedor), un
 * registro privado, el módulo de ejemplo instalado como dice docs/servidor-propio.md y un taller de mentira. Solo con
 * DVI_CHECK_SERVER=1: descarga Ubuntu, Docker, PostgreSQL y Node, y tarda unos minutos. DVI_CHECK_PLATFORM=linux/amd64
 * lo pasa en el otro procesador; DOCKER_HOST, en el Docker de otra máquina.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildBundle } from '../../packages/module/src/build'
import { REPO } from '../helpers'

const enabled = process.env.DVI_CHECK_SERVER === '1'
const platform = process.env.DVI_CHECK_PLATFORM ? ['--platform', process.env.DVI_CHECK_PLATFORM] : []
const SERVER = `dvi-server-${process.pid}`, FOLDER = '/opt/notes-pruebas', REPOSITORY = '127.0.0.1:5000/acme/notes'
const work = mkdtempSync(join(tmpdir(), 'dvi-server-'))
const images: string[] = []
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 })
after(() => {
  if (enabled && !process.env.DVI_KEEP_SERVER) {
    spawnSync('docker', ['rm', '-fv', SERVER])
    if (images.length) spawnSync('docker', ['image', 'rm', '-f', ...images])
  }
  rmSync(work, { recursive: true, force: true })
})

/** Una orden de root en el servidor. */
function run(command: string, input = ''): { code: number | null; output: string } {
  const result = spawnSync('docker', ['exec', '-i', SERVER, 'bash', '-c', command], { encoding: 'utf8', input, maxBuffer: 1 << 26 })
  return { code: result.status, output: `${result.stdout}${result.stderr}` }
}
function ok(command: string, input = ''): string {
  const { code, output } = run(command, input)
  assert.equal(code, 0, `${command}\n${output}`)
  return output.trim()
}
const workshop = (change: object = {}) => JSON.parse(ok(`curl -fsS -d @- http://127.0.0.1:7999/test`, JSON.stringify(change)))
async function until(what: string, check: () => boolean, seconds = 90) {
  for (let i = 0; i < seconds; i++) { if (check()) return; await sleep(1000) }
  assert.fail(`No ha pasado: ${what}\n${run('journalctl -u "dvi-executor@*" -n 30 --no-pager -o cat').output}`)
}
const key = (letter: string) => `dvi_p_${letter.repeat(43)}`

test('executor/install.sh: monta el ejecutor, instala lo autorizado, cambia la clave, aguanta un reinicio y se quita', { skip: !enabled, timeout: 1_200_000 }, async () => {
  // Dos versiones del módulo de ejemplo, con el paquete de producción.
  const context = join(work, 'image'); mkdirSync(context)
  execFileSync('npm', ['run', '-s', 'build:ui', '--workspace', '@dvi-base/example-notes'], { cwd: REPO, stdio: 'pipe' })
  cpSync(join(REPO, 'examples/notes/dist/ui'), join(context, 'ui'), { recursive: true })
  cpSync(join(REPO, 'examples/notes/migrations'), join(context, 'migrations'), { recursive: true })
  await buildBundle(join(REPO, 'examples/notes/src/server/main.ts'), join(context, 'server.cjs'), 'production')
  const from = /^FROM (node:\S+) AS node24$/m.exec(readFileSync(join(REPO, 'template/Dockerfile'), 'utf8'))![1]
  writeFileSync(join(context, 'Dockerfile'), `FROM ${from}\nWORKDIR /app\nCOPY . .\nARG BUILD_REVISION\nENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 MIGRATIONS_DIR=/app/migrations UI_DIR=/app/ui BUILD_REVISION=$BUILD_REVISION\nLABEL org.opencontainers.image.revision=$BUILD_REVISION\nUSER node\nCMD ["node", "server.cjs"]\n`)
  for (const digit of ['1', '2']) {
    docker('build', '-q', ...platform, '-t', `${REPOSITORY}:v${digit}`, '--build-arg', `BUILD_REVISION=${digit.repeat(40)}`, context)
    images.push(`${REPOSITORY}:v${digit}`)
  }
  docker('build', '-q', ...platform, '-t', 'dvi-server-test', join(import.meta.dirname))

  // El servidor, con el registro privado y el taller.
  docker('run', '-d', ...platform, '--name', SERVER, '--privileged', '--cgroupns=private', '--tmpfs', '/run', '--tmpfs', '/tmp', '-v', '/var/lib/docker', '-v', '/var/lib/containerd', 'dvi-server-test')
  await until('Docker responde', () => run('docker info').code === 0)
  execFileSync('bash', ['-c', `docker save ${images.join(' ')} | docker exec -i ${SERVER} docker load`], { stdio: 'pipe' })
  ok('mkdir -p /srv/test && cat > /srv/test/htpasswd', 'persona:$2y$05$s8frM/hpbGPUyxJCqyyw0ecB5KjWiihK7N/XPltIuwrNxM0Ni2kNO\n') // persona:permiso
  ok(`docker run -d --restart always --name registry --network host -v /srv/test:/auth:ro -e REGISTRY_AUTH=htpasswd -e REGISTRY_AUTH_HTPASSWD_REALM=r -e REGISTRY_AUTH_HTPASSWD_PATH=/auth/htpasswd registry:2`)
  ok('cat > /srv/test/workshop.mjs', readFileSync(join(import.meta.dirname, 'workshop.mjs'), 'utf8'))
  ok(`docker run -d --restart always --name workshop --network host -v /srv/test:/t:ro --entrypoint node ${images[0]} /t/workshop.mjs`)
  await until('el registro responde', () => run('echo permiso | docker login 127.0.0.1:5000 -u persona --password-stdin').code === 0)
  ok(`docker push -q ${images[0]} && docker push -q ${images[1]}`)
  docker('cp', join(REPO, 'executor'), `${SERVER}:/root/executor`)
  const install = (code: number, args: string, input = '') => {
    const result = run(`DVI_URL=http://127.0.0.1:7999/v1 bash /root/executor/install.sh ${args}`, input)
    assert.equal(result.code, code, result.output); assert.doesNotMatch(result.output, /dvi_p_/)
    return result.output
  }

  // Sin el módulo no monta nada.
  assert.match(install(2, 'notes-pruebas --key-from-stdin', key('a')), /instala antes el módulo a mano/)
  // El módulo, como en docs/servidor-propio.md (paso 5).
  ok(`install -d -m 0755 ${FOLDER}`)
  ok(`cat > ${FOLDER}/compose.yaml`, readFileSync(join(REPO, 'template/deploy/compose.server.yaml'), 'utf8').replaceAll('__SCHEMA__', 'notes'))
  docker('cp', join(REPO, 'template/deploy/install.sh'), `${SERVER}:${FOLDER}/install.sh`)
  docker('cp', join(REPO, 'packages/module/assets/postgres-init.sh'), `${SERVER}:${FOLDER}/postgres-init.sh`)
  ok(`cd ${FOLDER} && chmod 0644 compose.yaml && chmod 0755 install.sh postgres-init.sh && ( umask 077; printf 'DVI_POSTGRES_PASSWORD=a\nDVI_OWNER_PASSWORD=b\nDVI_RUNTIME_PASSWORD=c\nPIMIA_BASE_URL=https://{tenant}.test.invalid\nPIMIA_TENANT_ID=\nPIMIA_HOST_ORIGINS=https://panel.test.invalid\nMODULE_PORT=7101\n' > .env ) && bash install.sh ${images[0]}`)
  const running = () => /"commit":"(\d)/.exec(run('curl -fsS http://127.0.0.1:7101/api/version').output)?.[1]
  assert.equal(running(), '1')

  // Lo que no es una clave, y una que el taller no acepta: no queda nada en marcha ni la clave guardada.
  assert.match(install(2, 'notes-pruebas'), /Falta la clave/)
  assert.match(install(2, 'notes-pruebas --key-from-stdin', 'hola'), /no es una clave del ejecutor/)
  assert.match(install(1, 'notes-pruebas --key-from-stdin', key('x')), /El taller no acepta esa clave/)
  ok('test -z "$(ls /etc/dvi-executor/notes-pruebas)" && ! systemctl is-active -q dvi-executor@notes-pruebas')

  // Con la buena, queda en marcha.
  workshop({ keys: [key('a')] })
  assert.match(install(0, `${FOLDER}/ --key-from-stdin`, `${key('a')}\n`), /Ejecutor en marcha: «Servidor de pruebas», para la vertical notas[^]*módulo dvi-base-notes /)
  await until('pregunta por la cola', () => workshop().seen > 0)
  // Es de root todo lo que ejecuta, y solo escribe en lo suyo y en las copias.
  assert.equal(ok('find /opt/dvi-executor ! -user root -o -perm /022'), '')
  assert.equal(ok(`stat -c '%U:%G %a' /etc/dvi-executor/notes-pruebas/token /etc/dvi-executor/notes-pruebas/config.json /etc/dvi-executor/docker/config.json ${FOLDER}/.env ${FOLDER}/install.sh ${FOLDER}/backups`),
    ['dvi-executor:dvi-executor 600', 'root:dvi-executor 640', 'root:dvi-executor 640', 'root:dvi-executor 640', 'root:root 644', 'dvi-executor:dvi-executor 700'].join('\n'))
  assert.equal(ok('ss -ltnpH | grep -c /opt/dvi-executor || true'), '0')

  // La persona autoriza la versión 2: la descarga con el permiso copiado, la instala con copia y lo dice.
  const deliver = (digit: string) => {
    const digest = ok(`docker image inspect --format '{{index .RepoDigests 0}}' ${REPOSITORY}:v${digit}`).split('@')[1]
    workshop({ reports: [], items: [{ entrega_id: `e-${digit}`, estado: 'autorizada', commit: digit.repeat(40), module: { owner: 'dvi-base', key: 'dvi-base-notes' }, ejecucion: null, blocked_by: null,
      image: { repository: REPOSITORY, digest, migraciones: ['0001_notes.sql'] } }] })
    return digest
  }
  const digest = deliver('2')
  ok(`docker image rm ${REPOSITORY}:v2`)
  await until('informa de la versión 2', () => workshop().reports.length === 1, 180)
  const [report] = workshop().reports
  assert.deepEqual([report.outcome, report.running_digest, report.mismatch], ['ok', digest, null], JSON.stringify(report))
  assert.equal(running(), '2')

  // Repetirlo deja lo mismo, y otra clave la sustituye solo si el taller la acepta. Se hace con lo que quedó en el servidor.
  install(0, 'notes-pruebas')
  assert.match(install(1, 'notes-pruebas --key-from-stdin', key('x')), /El taller no acepta esa clave/)
  ok(`grep -q '${key('a')}' /etc/dvi-executor/notes-pruebas/token`)
  workshop({ keys: [key('b')] })
  ok(`DVI_URL=http://127.0.0.1:7999/v1 bash /opt/dvi-executor/install.sh notes-pruebas --key-from-stdin`, key('b'))
  let seen = workshop().seen
  await until('pregunta con la clave nueva', () => workshop().seen > seen)

  // Con el permiso del registro caducado no lo da por bueno; con el nuevo de root, lo copia.
  ok(`printf '{"auths":{"127.0.0.1:5000":{"auth":"%s"}}}' "$(printf persona:otro | base64)" > /root/.docker/config.json`)
  assert.match(install(1, 'notes-pruebas'), /no puede descargar la imagen de 127\.0\.0\.1:5000/)
  ok('echo permiso | docker login 127.0.0.1:5000 -u persona --password-stdin'); install(0, 'notes-pruebas')

  // Un reinicio del servidor: vuelve solo.
  docker('restart', '-t', '60', SERVER)
  await until('el taller vuelve', () => run('curl -fsS http://127.0.0.1:7999/test -d {}').code === 0)
  workshop({ keys: [key('b')] }) // el de mentira no guarda nada; el ejecutor insiste cada vez más despacio
  await until('vuelve a preguntar tras el reinicio', () => workshop().seen > 0, 150)
  await until('el módulo vuelve', () => running() === '2')
  assert.equal(run('journalctl --no-pager | grep -c dvi_p_').output.trim(), '0')

  // Quitarlo no toca el módulo.
  install(0, 'notes-pruebas --remove')
  ok('test ! -e /etc/dvi-executor && test ! -e /opt/dvi-executor && ! id dvi-executor 2>/dev/null && ! systemctl is-active -q dvi-executor@notes-pruebas')
  assert.equal(running(), '2')
  ok(`test "$(stat -c '%U %a' ${FOLDER}/.env)" = 'root 600' && test -n "$(ls ${FOLDER}/backups)" && bash ${FOLDER}/install.sh "$(docker inspect --format '{{.Config.Image}}' notes-pruebas-module-1)"`)
})
