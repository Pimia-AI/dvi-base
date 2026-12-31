#!/bin/bash
# Prueba la instalación de Devia (devia.sh) con el motor y la aplicación de verdad, en carpetas temporales: ni ~/.cezar ni Aplicaciones.
#   tests/simulate-devia.sh <carpeta con devia-engine.tgz y devia-mac.zip>
set -euo pipefail
FILES="$(cd "${1:?Falta la carpeta con Devia: pimia/dist/release de su repositorio}" && pwd)"; HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(mktemp -d)"; trap 'rm -rf "$ROOT"' EXIT; fail() { echo "FALLA: $1"; exit 1; }
. "$HERE/versions.env"
# run <Mac de prueba>  →  instala en él; lo que dice queda en <Mac>/out
run() { local mac="$ROOT/$1"; mkdir -p "$mac/apps"; (set -euo pipefail; ok() { echo "  ✓ $1"; }; die() { echo "  ✗ $1"; exit 1; }
  . "$HERE/versions.env"; DEVIA="${FROM-$FILES}"; KIT="$mac"; export CEZ_HOME="$mac/data" DEVIA_APPS="$mac/apps"; [ -z "${SUM:-}" ] || DEVIA_ENGINE_SHA256="$SUM"; [ -z "${URL:-}" ] || DEVIA_FILES="$URL"
  . "$HERE/devia.sh"; install_devia; echo "abierta: $OPEN"; echo "motor: $(cez projects list | xargs)") >"$mac/out" 2>&1; }
current() { readlink "$ROOT/$1/data/versions/current"; }; app() { defaults read "$ROOT/$1/apps/Devia.app/Contents/Info" CFBundleVersion; }
fake() { mkdir -p "$ROOT/$1/data/versions/$2/node_modules/@open-mercato/cezar/dist"; echo "{\"version\":\"$2\",\"type\":\"module\"}" > "$ROOT/$1/data/versions/$2/node_modules/@open-mercato/cezar/package.json"
  echo "console.log('$2')" > "$ROOT/$1/data/versions/$2/node_modules/@open-mercato/cezar/dist/index.js"; ln -sfn "$2" "$ROOT/$1/data/versions/current"; }
fakeapp() { mkdir -p "$ROOT/$1/apps/Devia.app/Contents/MacOS"; defaults write "$ROOT/$1/apps/Devia.app/Contents/Info" CFBundleVersion "$2"; }

# El primero, descargándola de verdad, de un servidor en este mismo Mac.
node -e 'const fs=require("fs"),[dir,port]=process.argv.slice(1),s=require("http").createServer((q,r)=>fs.createReadStream(dir+"/"+q.url.slice(1)).on("error",()=>{r.statusCode=404;r.end()}).pipe(r)).listen(0,"127.0.0.1",()=>fs.writeFileSync(port,String(s.address().port)))' "$FILES" "$ROOT/port" & WEB=$!
# Las de prueba no se quedan en la lista de macOS: atenderían los enlaces en lugar de la de verdad.
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister; forget() { for a in "$ROOT"/*/apps/Devia.app; do "$LSREGISTER" -u "$a" 2>/dev/null || true; done; }
links() { "$LSREGISTER" -dump Bundle | awk -v app="$(cd "$ROOT/$1/apps" && pwd -P)/Devia.app " '/^path: /{mine=index($0,app)} mine&&/^claimed schemes:.*devia:/{found=1} END{exit !found}'; }
trap 'kill $WEB 2>/dev/null || true; forget; rm -rf "$ROOT"' EXIT; until [ -s "$ROOT/port" ]; do sleep 0.1; done
FROM= URL="http://127.0.0.1:$(cat "$ROOT/port")" run nuevo || { cat "$ROOT/nuevo/out"; fail "Mac sin nada"; }
[ "$(current nuevo)" = "$DEVIA_ENGINE" ] && [ "$(app nuevo)" = "$DEVIA_APP" ] && tail -1 "$ROOT/nuevo/out" | grep -q "^motor: ." || { cat "$ROOT/nuevo/out"; fail "no quedó instalada"; }
[ -z "$(ls -A "$ROOT/nuevo/data/versions" | grep staging)" ] || fail "dejó restos"; echo "Mac sin nada, descargándola: bien"
FROM=/no/existe run nuevo && grep -q "motor ya estaba al día" "$ROOT/nuevo/out" && grep -q "aplicación ya estaba al día" "$ROOT/nuevo/out" || { cat "$ROOT/nuevo/out"; fail "al repetirlo"; }; echo "repetirlo no descarga ni cambia nada: bien"

# El motor de verdad ya está probado arriba: se enlaza, para no instalarlo otra vez.
reuse() { mkdir -p "$ROOT/$1/data/versions"; cp -Rc "$ROOT/nuevo/data/versions/$DEVIA_ENGINE" "$ROOT/$1/data/versions/$DEVIA_ENGINE"; }
reuse vieja; fake vieja 0.20.0+pimia.2; fakeapp vieja 0.1.19.1; "$LSREGISTER" -f "$ROOT/vieja/apps/Devia.app" 2>/dev/null || true; echo '{"mio":1}' > "$ROOT/vieja/data/config.json"; run vieja || { cat "$ROOT/vieja/out"; fail "sobre una Devia vieja"; }
[ "$(current vieja)" = "$DEVIA_ENGINE" ] && [ "$(app vieja)" = "$DEVIA_APP" ] && [ -d "$ROOT/vieja/data/versions/0.20.0+pimia.2" ] && [ "$(cat "$ROOT/vieja/data/config.json")" = '{"mio":1}' ] && grep -q "0.20.0+pimia.2, sigue en el menú" "$ROOT/vieja/out" || fail "no la puso al día"; echo "una Devia vieja se pone al día, con sus ajustes y la de antes a mano: bien"
links vieja || fail "macOS no sabe que la nueva abre los enlaces devia://"; echo "y macOS sabe que la nueva abre los enlaces devia://: bien"
fake nueva 0.20.0+pimia.99; fakeapp nueva 0.1.19.99; FROM=/no/existe run nueva || { cat "$ROOT/nueva/out"; fail "sobre una más nueva"; }
[ "$(current nueva)" = 0.20.0+pimia.99 ] && [ "$(app nueva)" = 0.1.19.99 ] || fail "la bajó de versión"; echo "una más nueva se queda: bien"
fake abierta 0.20.0+pimia.99; fakeapp abierta 0.1.19.1; printf '#!/bin/bash\nsleep 60 & wait\n' > "$ROOT/abierta/apps/Devia.app/Contents/MacOS/devia"; chmod +x "$ROOT/abierta/apps/Devia.app/Contents/MacOS/devia"; "$ROOT/abierta/apps/Devia.app/Contents/MacOS/devia" & P=$!; sleep 0.5
FROM=/no/existe run abierta && grep -q "Devia está abierta" "$ROOT/abierta/out" && grep -q "abierta: 1" "$ROOT/abierta/out" && [ "$(app abierta)" = 0.1.19.1 ] || { cat "$ROOT/abierta/out"; fail "con Devia abierta"; }; pkill -P $P || true; kill $P 2>/dev/null || true; wait $P 2>/dev/null || true; echo "si está abierta, no la cambia debajo: bien"
fake mala 0.20.0+pimia.2; if SUM=0000 run mala; then fail "instaló un fichero que no es el esperado"; fi
[ "$(current mala)" = 0.20.0+pimia.2 ] && [ ! -e "$ROOT/mala/apps/Devia.app" ] && grep -q "no es el fichero esperado" "$ROOT/mala/out" || { cat "$ROOT/mala/out"; fail "con un fichero cambiado"; }; echo "un fichero cambiado no se instala y deja lo que había: bien"
fake sinred 0.20.0+pimia.2; if FROM= URL=http://127.0.0.1:9 run sinred; then fail "siguió sin descargar"; fi; [ "$(current sinred)" = 0.20.0+pimia.2 ] && grep -q "No se pudo descargar" "$ROOT/sinred/out" || { cat "$ROOT/sinred/out"; fail "sin conexión"; }; echo "sin conexión lo dice y deja lo que había: bien"
mkdir -p "$ROOT/web"; cp "$FILES"/* "$ROOT/web/"; xattr -w com.apple.quarantine "0083;00000000;Safari;" "$ROOT/web/devia-mac.zip"; fake web 0.20.0+pimia.2; if FROM="$ROOT/web" run web; then fail "instaló una que macOS bloquearía"; fi
[ "$(current web)" = 0.20.0+pimia.2 ] && grep -q "por el navegador" "$ROOT/web/out" || { cat "$ROOT/web/out"; fail "con la marca del navegador"; }; echo "si la carpeta vino del navegador, lo dice antes de tocar nada: bien"
