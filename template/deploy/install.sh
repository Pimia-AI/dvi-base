#!/usr/bin/env bash
# Instala una imagen del módulo en el servidor, con copia de la base de datos antes y vuelta a la imagen anterior si algo
# falla. Va junto a compose.yaml, en /opt/<proyecto>/ (el nombre de la carpeta es el del proyecto de Compose), y sirve
# igual para la instalación de pruebas y para la de los clientes: instala en la de los clientes la misma imagen que
# probaste. La imagen del módulo ya tiene que estar en el servidor (`docker pull`); solo descarga la de PostgreSQL, si falta.
#
#   bash install.sh <imagen>                     instala; para volver a la anterior, lo mismo con su imagen
#   bash install.sh <imagen> --no-way-back       acepta una versión de la que solo se vuelve con la copia
#   bash install.sh <imagen> --restore <copia>   vuelve a esa copia, con esa imagen: se pierde lo apuntado después de ella
#
# Se puede volver a la imagen anterior si las migraciones nuevas llevan la marca `-- dvi:additive` (AGENTS.md §3) y la
# imagen anterior está hecha con una base que la entiende. Si no, este guion lo dice antes de tocar nada y no instala;
# con --no-way-back para el módulo mientras hace la copia, para que no se pierda nada si hay que volver a ella.
#
# Sale con 0 si la versión pedida responde; 1 si no se ha instalado (sigue la anterior); 2 si la orden está mal;
# 3 si hace falta --no-way-back, y 4 si el módulo ha quedado parado.
set -uo pipefail
umask 077

say() { echo "$*"; }
stop_with() { local code=$1; shift; echo "$*" >&2; exit "$code"; }
usage() { stop_with 2 'Uso: bash install.sh <imagen> [--no-way-back | --restore <copia>]'; }

image=${1:-}; accept=no; restore_from=
[ -n "$image" ] && [ "${image#-}" = "$image" ] || usage
shift
while [ $# -gt 0 ]; do
  case $1 in
    --no-way-back) accept=yes ;;
    --restore) [ -n "${2:-}" ] || usage; restore_from=$(realpath "$2") || usage; shift ;;
    *) usage ;;
  esac
  shift
done

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 2
project=$(basename "$PWD")
port=$(sed -n 's/^MODULE_PORT=//p' .env 2>/dev/null | tail -1)
[ -f compose.yaml ] && [ -n "$port" ] || stop_with 2 "En $PWD tienen que estar compose.yaml y .env, con MODULE_PORT."
# Una sola instalación a la vez, la lance una persona o el ejecutor. El cerrojo se suelta solo al terminar.
if command -v flock >/dev/null; then exec 9<compose.yaml; flock -n 9 || stop_with 1 'Ya hay otra instalación en marcha en esta carpeta. Esta no ha cambiado nada.'; fi
[ -z "$restore_from" ] || [ -s "$restore_from" ] || stop_with 2 "La copia $restore_from no existe o está vacía."

# Compose con una imagen concreta, sin leer nunca de la entrada del guion.
dc() { local with=$1; shift; DVI_IMAGE=$with docker compose -p "$project" --project-directory . "$@" </dev/null; }
in_postgres() { DVI_IMAGE=$image docker compose -p "$project" --project-directory . exec -T postgres sh -c "$@"; }
revision_of() { docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1" 2>/dev/null; }
ask() { curl -fsS -m 3 "http://127.0.0.1:$port$1" 2>/dev/null; }

revision=$(revision_of "$image") || stop_with 2 "La imagen $image no está en este servidor."
[[ $revision =~ ^[0-9a-f]{40}$ ]] || stop_with 2 "La imagen $image no dice de qué commit es: ¿es la de producción del módulo?"
previous=$(docker inspect --format '{{.Config.Image}}' "$project-module-1" 2>/dev/null || true)
[ -z "$previous" ] || revision_of "$previous" >/dev/null || stop_with 2 "La imagen instalada ($previous) ya no está en este servidor: sin ella no hay a qué volver."

# Arranca una imagen y espera hasta un minuto a que responda esa versión y esté lista. Si se cae una y otra vez, no espera más.
start() {
  local with=$1 expected; expected=$(revision_of "$with")
  dc "$with" up -d --no-build --pull never >"$log" 2>&1 || return 1
  for _ in $(seq 1 60); do
    if ask /api/version | grep -q "\"commit\":\"$expected\"" && ask /readyz >/dev/null; then return 0; fi
    [ "$(docker inspect --format '{{.RestartCount}}' "$project-module-1" 2>/dev/null || echo 0)" -lt 5 ] || return 1
    sleep 1
  done
  return 1
}
why() { DVI_IMAGE=$image docker compose -p "$project" --project-directory . logs --no-log-prefix --tail 4 migrate module </dev/null 2>/dev/null; tail -4 "$log"; }
backup() {
  mkdir -p backups && copy="$PWD/backups/$(date -u +%Y%m%dT%H%M%SZ)-before-${revision:0:12}.dump"
  in_postgres 'pg_dump -U "$POSTGRES_USER" -Fc "$MODULE_DB"' </dev/null >"$copy" 2>"$log" && [ -s "$copy" ]
}
# Pone la copia en una base nueva con el nombre de siempre. La que había no se borra: queda como <base>_replaced_<hora>. Si
# la copia no se puede leer entera, todo vuelve a como estaba.
restore() {
  local kept; kept="replaced_$(date -u +%Y%m%d%H%M%S)"
  in_postgres 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE \"$MODULE_DB\" RENAME TO \"${MODULE_DB}_$1\""' sh "$kept" </dev/null >"$log" 2>&1 || return 1
  if ! in_postgres 'pg_restore -U "$POSTGRES_USER" -d postgres --create --exit-on-error' <"$1" >"$log" 2>&1; then
    in_postgres 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS \"$MODULE_DB\"" -c "ALTER DATABASE \"${MODULE_DB}_$1\" RENAME TO \"$MODULE_DB\""' sh "$kept" </dev/null >/dev/null 2>&1
    return 1
  fi
  say "Copia restaurada. La base que había queda guardada con el sufijo _$kept."
}

log=$(mktemp); trap 'rm -f "$log"' EXIT
# En un servidor nuevo, PostgreSQL no está: se descarga. El módulo, nunca (arranca exactamente la imagen pedida).
dc "$image" up -d --wait --no-recreate --no-build --pull missing postgres >"$log" 2>&1 || { tail -4 "$log" >&2; stop_with 1 'PostgreSQL no arranca. No se ha cambiado nada.'; }

if [ -n "$restore_from" ]; then
  say "Se para el módulo para volver a la copia $restore_from."
  dc "$image" stop module >"$log" 2>&1
  backup || { tail -4 "$log" >&2; [ -z "$previous" ] || start "$previous"; stop_with 1 'No se pudo copiar la base actual. No se ha restaurado nada.'; }
  say "Antes, copia de lo que había: $copy"
  if ! restore "$restore_from"; then
    tail -4 "$log" >&2
    [ -n "$previous" ] && start "$previous" && stop_with 1 "No se pudo restaurar. Sigue la versión que había ($previous), con sus datos."
    stop_with 4 'No se pudo restaurar. El módulo está parado.'
  fi
  start "$image" || { why >&2; stop_with 4 "La imagen $image no arranca con esa copia. El módulo está parado."; }
  say "Instalada $revision con la copia restaurada."
  exit 0
fi

# Qué cambia en la base de datos. Sin la conexión del propietario: una imagen de una base anterior, que no conoce --plan,
# para por configuración en vez de migrar.
plan=$(dc "$image" run --rm --no-deps -T -e DATABASE_OWNER_URL= migrate node server.cjs migrate --plan 2>"$log" | grep '"step":"migrations' | tail -1)
no_way_back=
case $plan in
  *'"status":"ok"'*'"pending":[]'*) say 'Esta versión no cambia la base de datos.' ;;
  *'"status":"ok"'*)
    say "Migraciones por aplicar: $(sed 's/.*"pending":\[\([^]]*\)\].*/\1/' <<<"$plan")"
    if [ -n "$previous" ]; then
      if [[ $plan != *'"additive":true'* ]]; then
        no_way_back="no solo añaden, o no llevan la marca dvi:additive: $(sed 's/.*"not_additive":\[\([^]]*\)\].*/\1/' <<<"$plan")"
      elif ! ask /.well-known/pimia-module | grep -Eq '"commit":"[0-9a-f]{40}"'; then
        no_way_back='la versión instalada está hecha con una base que no entiende la marca dvi:additive, o no responde'
      fi
    fi ;;
  *'"reason":"configuration"'*) no_way_back='la imagen está hecha con una base anterior y no sabe decir qué cambia en la base de datos' ;;
  '') tail -4 "$log" >&2; stop_with 1 'La imagen no ha dicho qué cambia en la base de datos. No se ha cambiado nada.' ;;
  *) stop_with 1 "Esta versión no puede trabajar con la base de datos que hay. No se ha cambiado nada. $(sed 's/.*"message":"\(.*\)"}.*/\1/' <<<"$plan")" ;;
esac
if [ -n "$no_way_back" ]; then
  say "Después de instalarla no se podrá volver a la imagen anterior: $no_way_back."
  [ "$accept" = yes ] || stop_with 3 'No se ha cambiado nada. Para instalarla igual, con el módulo parado mientras se hace la copia: --no-way-back.'
  dc "$image" stop module >"$log" 2>&1
fi

if ! backup; then
  tail -4 "$log" >&2
  [ -z "$no_way_back" ] || [ -z "$previous" ] || start "$previous" || stop_with 4 'No se pudo hacer la copia y el módulo no ha vuelto a arrancar.'
  stop_with 1 'No se pudo hacer la copia. No se ha cambiado nada.'
fi
say "Copia: $copy"

if start "$image"; then
  say "Instalada $revision."
  [ -z "$previous" ] || [ -n "$no_way_back" ] || say "Para volver a la anterior: bash install.sh $previous"
  [ -z "$no_way_back" ] || say "Para volver a la anterior, perdiendo lo apuntado desde ahora: bash install.sh ${previous:-<imagen>} --restore $copy"
  exit 0
fi

why >&2
[ -n "$previous" ] || stop_with 4 'La versión no arranca y no había otra instalada.'
say 'La versión nueva no arranca. Se vuelve a la anterior.'
if start "$previous"; then
  [[ $plan == *'"pending":[]'* ]] || say 'Si las migraciones nuevas llegaron a aplicarse, siguen aplicadas: la próxima versión tiene que llevarlas tal cual. Si hay que corregir algo, en otra migración.'
  stop_with 1 "Sigue instalada la anterior ($previous). No se ha perdido nada."
fi
if [ -n "$no_way_back" ]; then
  dc "$previous" stop module >"$log" 2>&1
  if restore "$copy" && start "$previous"; then stop_with 1 "Sigue instalada la anterior ($previous), con la copia de antes de empezar. No se ha perdido nada."; fi
fi
why >&2
stop_with 4 "La anterior tampoco arranca. El módulo está parado. La copia de antes de empezar: $copy"
