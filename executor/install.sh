#!/usr/bin/env bash
# Monta el ejecutor de Pimia en tu servidor: el proceso que pregunta al taller qué versión has autorizado, la instala con el
# `install.sh` del módulo y dice cómo ha quedado. La guía es docs/ejecutor.md. Se lanza como root, en el servidor:
#
#   bash install.sh <proyecto> --key-from-stdin < <clave>   lo monta para el módulo de /opt/<proyecto>, o le cambia la clave
#   bash install.sh <proyecto>                              lo actualiza: programa, permisos y acceso al registro de imágenes
#   bash install.sh <proyecto> --remove                     lo quita; el módulo sigue en marcha
#
# La clave entra por la entrada estándar y nunca se imprime. Una clave que el taller no acepta no sustituye a la que había.
# Se puede repetir: deja lo mismo. No abre ningún puerto.
#
# Sale con 0 si queda en marcha; 1 si algo ha fallado, y 2 si la orden está mal o falta algo antes de empezar.
set -euo pipefail
umask 077

DVI_URL=${DVI_URL:-https://dvi-api.taskai.work/v1}
NODE_VERSION=24.22.0
NODE_SHA256_x64=28ea0a438de9a13bd7891fd758eee6c7819ee8af5442dfd8d45bd65e56d4228c
NODE_SHA256_arm64=b7e7991d5407815adfa74a2a9cd4db683552c8ce32ff4a295c22e972849c3f5d

ACCOUNT=dvi-executor
APP=/opt/dvi-executor
CONFIG=/etc/dvi-executor
STATE=/var/lib/dvi-executor
UNIT=/etc/systemd/system/dvi-executor@.service

say() { echo "$*"; }
stop_with() { local code=$1; shift; echo "$*" >&2; exit "$code"; }
usage() { stop_with 2 'Uso: bash install.sh <proyecto> [--key-from-stdin | --remove]   (<proyecto> es la carpeta del módulo en /opt)'; }

project= action=install
for argument in "$@"; do
  case $argument in
    --key-from-stdin) [ "$action" = install ] || usage; action=key ;;
    --remove) [ "$action" = install ] || usage; action=remove ;;
    -*) usage ;;
    *) [ -z "$project" ] || usage; project=${argument%/}; project=${project#/opt/} ;;
  esac
done
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage
[ "$(id -u)" = 0 ] || stop_with 2 'Hay que lanzarlo como root (con sudo).'

folder=/opt/$project
service=dvi-executor@$project
settings=$CONFIG/$project

if [ "$action" = remove ]; then
  [ -d "$settings" ] || stop_with 2 "En este servidor no hay un ejecutor para $project."
  # Al parar, deja acabar la instalación que esté en marcha.
  systemctl disable --now "$service"
  rm -rf "$settings" "${STATE:?}/$project"
  [ ! -f "$folder/.env" ] || { chown root:root "$folder/.env"; chmod 0600 "$folder/.env"; }
  [ ! -d "$folder/backups" ] || chown root:root "$folder/backups"
  if [ -z "$(find "$CONFIG" -mindepth 2 -maxdepth 2 -name token)" ]; then
    rm -rf "$CONFIG" "$APP" "$STATE" "$UNIT"
    systemctl daemon-reload
    userdel "$ACCOUNT"
  fi
  say "Ejecutor de $project quitado. El módulo sigue en marcha y sus copias siguen en $folder/backups."
  say 'Falta retirarlo en el taller, en «Servidores», en «Ver el instalador»: así su clave deja de valer.'
  exit 0
fi

# ---- Lo que tiene que haber antes de empezar. Hasta el paso siguiente no se cambia nada.
for command in curl tar sha256sum flock systemctl runuser docker; do
  command -v "$command" >/dev/null || stop_with 2 "Falta $command en este servidor. ¿Está preparado con docs/servidor-propio.md?"
done
docker compose version >/dev/null 2>&1 || stop_with 2 'Falta Docker Compose en este servidor.'
getent group docker >/dev/null || stop_with 2 'No existe el grupo docker: ¿Docker está instalado con los paquetes de docker.com?'
case $(uname -m) in
  x86_64) arch=x64 node_sha256=$NODE_SHA256_x64 ;;
  aarch64 | arm64) arch=arm64 node_sha256=$NODE_SHA256_arm64 ;;
  *) stop_with 2 "Este procesador no vale ($(uname -m)): tiene que ser Intel, AMD o ARM de 64 bits." ;;
esac
[ ! -e "$CONFIG/config.json" ] && [ ! -d "$APP/node" ] || stop_with 2 "En $CONFIG ya hay un ejecutor montado a mano. No se ha tocado nada."
source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ -f "$source_dir/dvi-executor.mjs" ] || stop_with 2 "Junto a este guion tiene que estar dvi-executor.mjs."
for file in compose.yaml .env install.sh; do
  [ -f "$folder/$file" ] || stop_with 2 "Falta $folder/$file: instala antes el módulo a mano una vez (docs/servidor-propio.md, paso 5)."
done
grep -q -e '--no-way-back' "$folder/install.sh" || stop_with 2 "El install.sh de $folder es de una plantilla anterior. Pon el de la plantilla de dvi-base."
container=$project-module-1
image=$(docker inspect --format '{{.Config.Image}}' "$container" 2>/dev/null) || stop_with 2 "El módulo no está en marcha: no existe el contenedor $container."
port=$(sed -n 's/^MODULE_PORT=//p' "$folder/.env" | tail -1)
module=$(curl -fsS -m 5 "http://127.0.0.1:$port/.well-known/pimia-module" 2>/dev/null | sed -n 's/.*"module": *"[^"/]*\/\([a-z0-9-]*\)".*/\1/p') || true
[ -n "$module" ] || stop_with 2 "El módulo de $folder no responde en el puerto $port, o es de una base anterior que no dice cuál es."

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
if [ "$action" = key ]; then
  [ ! -t 0 ] || stop_with 2 'La clave se pasa por la entrada estándar, desde el fichero descargado: … --key-from-stdin < <fichero>'
  head -c 4096 | tr -d '\r\n' >"$work/key"
  grep -Eqx 'dvi_p_[A-Za-z0-9_-]{20,}' "$work/key" || stop_with 2 'Lo que ha llegado no es una clave del ejecutor. Es el fichero .dvi-token que se descarga del taller, en «Servidores», en el apartado «Instalador».'
elif [ ! -f "$settings/token" ]; then
  stop_with 2 "Falta la clave. La persona la descarga del taller, en «Servidores», en el apartado «Instalador», y entra así: bash install.sh $project --key-from-stdin < <fichero>"
fi

# ---- El usuario y el programa. Todo lo que ejecuta es de root: quien pueda cambiarlo controla Docker, que equivale a root.
id "$ACCOUNT" >/dev/null 2>&1 || useradd --system --user-group --home-dir "$STATE" --shell /usr/sbin/nologin "$ACCOUNT"
usermod -aG docker "$ACCOUNT"
install -d -m 0755 -o root -g root "$APP"
install -d -m 0711 -o root -g root "$STATE"
install -d -m 0750 -o root -g "$ACCOUNT" "$CONFIG" "$CONFIG/docker" "$settings"
if [ "$("$APP/node" --version 2>/dev/null)" != "v$NODE_VERSION" ]; then
  say "Se descarga Node $NODE_VERSION, solo para el ejecutor."
  name=node-v$NODE_VERSION-linux-$arch
  curl -fsSL --retry 3 -o "$work/node.tar.gz" "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.gz" || stop_with 1 'No se pudo descargar Node de nodejs.org.'
  echo "$node_sha256  $work/node.tar.gz" | sha256sum --check --status || stop_with 1 'Node ha llegado cambiado: no es el fichero oficial. No se instala.'
  tar -xzf "$work/node.tar.gz" -C "$work" --no-same-owner "$name/bin/node"
  install -m 0755 -o root -g root "$work/$name/bin/node" "$APP/node.new" && mv "$APP/node.new" "$APP/node"
fi
if [ "$source_dir" != "$APP" ]; then
  # Quedan los dos en el servidor, para cambiar la clave o quitarlo sin volver a copiarlos.
  for file in dvi-executor.mjs install.sh; do install -m 0644 -o root -g root "$source_dir/$file" "$APP/$file.new" && mv "$APP/$file.new" "$APP/$file"; done
fi

# ---- La carpeta del módulo: el ejecutor lee la configuración y solo escribe en las copias.
chown root:root "$folder" "$folder/compose.yaml" "$folder/install.sh"
chmod 0755 "$folder" && chmod 0644 "$folder/compose.yaml" "$folder/install.sh"
chown "root:$ACCOUNT" "$folder/.env" && chmod 0640 "$folder/.env"
install -d -m 0700 -o "$ACCOUNT" -g "$ACCOUNT" "$folder/backups"

# ---- El acceso al registro de imágenes: solo el de este módulo, copiado del `docker login` que ya hizo root.
registry=${image%%/*}
cat >"$work/registry.mjs" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const [registry, from, to, out] = process.argv.slice(2)
const read = path => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return {} } }
const auth = read(from).auths?.[registry]?.auth
const current = read(to).auths ?? {}
if (auth) current[registry] = { auth }
writeFileSync(out, JSON.stringify({ auths: current }, null, 2) + '\n')
process.exit(current[registry] ? 0 : 3)
JS
"$APP/node" "$work/registry.mjs" "$registry" /root/.docker/config.json "$CONFIG/docker/config.json" "$work/docker.json" ||
  say "Aviso: root no ha entrado en $registry con docker login. Si la imagen es privada, no podrá descargarla."
# Solo se escribe si cambia: el ejecutor vuelve a comprobar el acceso cuando ve el fichero nuevo.
cmp -s "$work/docker.json" "$CONFIG/docker/config.json" || install -m 0640 -o root -g "$ACCOUNT" "$work/docker.json" "$CONFIG/docker/config.json"
as_executor() { runuser -u "$ACCOUNT" -- env HOME="$STATE/$project" DOCKER_CONFIG="$CONFIG/docker" "$@"; }
install -d -m 0750 -o "$ACCOUNT" -g "$ACCOUNT" "$STATE/$project"
digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" 2>/dev/null | grep -m1 '@sha256:') || true
if [ -n "$digest" ] && ! as_executor docker pull -q "$digest" >/dev/null 2>"$work/pull"; then
  tail -2 "$work/pull" >&2
  stop_with 1 "El ejecutor no puede descargar la imagen de $registry. Repite el docker login con un token vigente (docs/servidor-propio.md, paso 4) y vuelve a lanzar esto."
fi

# ---- La configuración y la clave. Se prueba contra el taller antes de poner nada en su sitio.
configuration() {
  cat <<JSON
{
  "dvi_url": "$DVI_URL",
  "token_file": "$1",
  "diary_file": "$STATE/$project/diary.jsonl",
  "poll_seconds": 30,
  "modules": {
    "$module": {
      "container": "$container",
      "hook": ["bash", "$folder/install.sh", "{image}"],
      "hook_timeout_seconds": 900,
      "health_timeout_seconds": 120
    }
  }
}
JSON
}
token=$settings/token
if [ "$action" = key ]; then token=$settings/token.new; install -m 0600 -o "$ACCOUNT" -g "$ACCOUNT" "$work/key" "$token"; fi
configuration "$token" >"$work/check.json"
install -m 0640 -o root -g "$ACCOUNT" "$work/check.json" "$settings/check.json"
if ! as_executor "$APP/node" "$APP/dvi-executor.mjs" --config "$settings/check.json" --check >"$work/check" 2>"$work/error"; then
  rm -f "$settings/check.json" "$settings/token.new"
  if grep -q 'DVI 401' "$work/error"; then stop_with 1 'El taller no acepta esa clave: caducada, retirada o ya sustituida por otra. Pide una «Clave nueva» en «Servidores», en el apartado «Instalador»; si no sale, hay que crear otro instalador.'; fi
  cat "$work/error" >&2; stop_with 1 "No se ha podido comprobar la clave con el taller ($DVI_URL)."
fi
rm -f "$settings/check.json"
[ "$action" != key ] || mv "$token" "$settings/token"
configuration "$settings/token" >"$work/config.json"
install -m 0640 -o root -g "$ACCOUNT" "$work/config.json" "$settings/config.json"

# ---- El servicio: uno por módulo, con la misma plantilla.
cat >"$work/unit" <<EOF_UNIT
[Unit]
Description=Ejecutor de Pimia para %i
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=$ACCOUNT
Group=$ACCOUNT
ExecStart=$APP/node $APP/dvi-executor.mjs --config $CONFIG/%i/config.json
Environment=HOME=$STATE/%i
Environment=DOCKER_CONFIG=$CONFIG/docker
Restart=on-failure
RestartSec=10
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$STATE/%i /opt/%i/backups
ProtectHome=true
PrivateTmp=true
# Al parar el servicio o reiniciar el servidor, deja acabar la instalación en marcha en vez de cortarla a medias.
KillMode=mixed
TimeoutStopSec=1200

[Install]
WantedBy=multi-user.target
EOF_UNIT
install -m 0644 -o root -g root "$work/unit" "$UNIT"
systemctl daemon-reload
systemctl enable -q "$service"
systemctl restart "$service"
sleep 3
systemctl is-active -q "$service" || { journalctl -u "$service" -n 5 --no-pager -o cat >&2; stop_with 1 'El ejecutor no se mantiene en marcha.'; }

"$APP/node" -e '
const c = JSON.parse(require("fs").readFileSync(0, "utf8")), i = c.installation
console.log(`Ejecutor en marcha: «${i.name}», para la vertical ${i.vertical} y su entorno ${i.destino}.`)
for (const r of c.registries) if (r.expires_at) console.log(`El permiso para descargar imágenes de ${r.registry} caduca el ${r.expires_at.slice(0, 10)}.`)
' <"$work/check"
say "Instalará en $folder las versiones del módulo $module que autorices. Lo que hace: journalctl -u $service -f"
