#!/bin/bash
# Copia el módulo de la carpeta actual a una dvi-base propia y deja sus dependencias instaladas. Lo usan check-module.sh
# y preview-module.sh (con `source`): el módulo no se puede probar suelto, porque sus paquetes viven en dvi-base.
#   sync_module <base>  →  deja en MODULE_DIR la carpeta del módulo dentro de esa base
sync_module() {
  local base="$1" src key stamp
  src="$(pwd)"
  [ -f "$src/module.json" ] || { echo "Ejecútalo desde la raíz del módulo (donde está module.json)."; return 2; }
  key="$(node -p 'JSON.parse(require("fs").readFileSync("module.json","utf8")).key')"
  case "$key" in ''|*[!a-z0-9-]*) echo "La clave de module.json no es válida."; return 2;; esac
  MODULE_DIR="$base/examples/$key"
  mkdir -p "$MODULE_DIR"
  find "$MODULE_DIR" -mindepth 1 -maxdepth 1 ! -name node_modules ! -name .dvi -exec rm -rf {} +
  tar --exclude ./.git --exclude ./.ai --exclude ./.claude --exclude ./.agents --exclude node_modules --exclude ./dist --exclude ./.dvi/local.env -cf - . | tar -C "$MODULE_DIR" -xf -
  # Solo se reinstala si cambian las dependencias del módulo.
  stamp="$(shasum "$MODULE_DIR/package.json" | cut -d' ' -f1)"
  if [ "$(cat "$base/.module-deps" 2>/dev/null)" != "$stamp" ]; then
    (cd "$base" && npm install --no-audit --no-fund --loglevel=error >/dev/null) || { echo "No se pudieron instalar las dependencias."; return 1; }
    echo "$stamp" > "$base/.module-deps"
  fi
}
# Un solo uso de cada base a la vez. macOS no trae `flock`: vale una carpeta, con el proceso que la tiene dentro.
lock_base() {
  local lock="$1/.in-use" owner
  while ! mkdir "$lock" 2>/dev/null; do
    owner="$(cat "$lock/pid" 2>/dev/null)"
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$lock"; continue; fi
    sleep 1
  done
  echo $$ > "$lock/pid"
  LOCK_DIR="$lock"
}
