#!/bin/bash
# Comprueba el módulo de la carpeta actual: tipos, pruebas, base de datos (PostgreSQL desechable en Docker) y pantallas.
# Lo ejecutan el flujo de Devia y el agente. Sale con 1 si algo falla y enseña el final de su salida.
set -uo pipefail
KIT="$(cd "$(dirname "$0")/.." && pwd)"; BASE="$KIT/base-check"
. "$KIT/bin/sync-module.sh"
OUT="$(mktemp -d)"; lock_base "$BASE"; trap 'rm -rf "$OUT" "$LOCK_DIR"' EXIT
sync_module "$BASE" || exit $?
cd "$BASE"; M="examples/$(basename "$MODULE_DIR")"; names=(); pids=()
start() { names+=("$1"); shift; "$@" >"$OUT/${#names[@]}" 2>&1 & pids+=($!); }
start "Tipos" npm run -s typecheck
start "Pruebas" node --import tsx --test "$M/tests/**/*.test.ts"
start "Pantallas" npm run -s build:ui --prefix "$M"
if ls "$M"/tests-db/*.test.ts >/dev/null 2>&1; then
  if docker info >/dev/null 2>&1; then start "Base de datos" node --import tsx packages/module/src/testing/with-postgres.ts "$M/tests-db/**/*.test.ts"
  else names+=("Base de datos"); echo "Docker no está en marcha: ábrelo y repite." >"$OUT/${#names[@]}"; false & pids+=($!); fi
fi
rc=0
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then echo "${names[$i]}: bien"; else rc=1; echo "${names[$i]}: FALLA"; tail -60 "$OUT/$((i + 1))"; fi
done
exit $rc
