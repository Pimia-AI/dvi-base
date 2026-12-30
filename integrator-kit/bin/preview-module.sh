#!/bin/bash
# Arranca el módulo de la carpeta actual para verlo en el navegador, con un Pimia simulado y datos de ejemplo. Es el botón
# «Start app» de Devia. Se queda en marcha hasta que se para, y entonces lo recoge todo.
set -uo pipefail
KIT="$(cd "$(dirname "$0")/.." && pwd)"; BASE="$KIT/base-preview"
. "$KIT/bin/sync-module.sh"
docker info >/dev/null 2>&1 || { echo "Docker no está en marcha: ábrelo y vuelve a probar."; exit 1; }
if [ -d "$BASE/.in-use" ] && kill -0 "$(cat "$BASE/.in-use/pid" 2>/dev/null)" 2>/dev/null; then echo "Ya hay un módulo abierto en otra tarea: páralo antes."; exit 1; fi
lock_base "$BASE"; MODULE_DIR=""; PROXY=""
cleanup() { trap - EXIT INT TERM; [ -z "$PROXY" ] || kill "$PROXY" 2>/dev/null; [ -z "$MODULE_DIR" ] || (cd "$MODULE_DIR" && npm run -s down >/dev/null 2>&1); rm -rf "$LOCK_DIR"; exit 0; }
trap cleanup EXIT INT TERM
sync_module "$BASE" || exit $?
cd "$BASE"
# La imagen lleva escrito el commit: la copia tiene que estar en git, aunque sea aquí.
git add -A >/dev/null 2>&1; git -c user.name=kit -c user.email=kit@example.invalid commit -qm "Vista previa" >/dev/null 2>&1 || true
cd "$MODULE_DIR"
# Los contenedores se mueven a otros puertos, y en los suyos se pone el intermediario que deja verlos dentro de Devia.
cat > compose.preview.yaml <<'Y'
services:
  module: { ports: !override ["127.0.0.1:7170:3000"] }
  dev-host: { ports: !override ["127.0.0.1:7171:7161"] }
Y
export COMPOSE_FILE=compose.yaml:compose.preview.yaml
npm run -s down >/dev/null 2>&1 # por si quedó algo a medias en los puertos de siempre
node "$KIT/bin/preview-proxy.mjs" & PROXY=$!
npm run -s up || exit 1
kill -0 "$PROXY" 2>/dev/null || exit 1
echo "Listo: ábrelo en http://127.0.0.1:7161/"
while :; do sleep 3600 & wait $!; done
