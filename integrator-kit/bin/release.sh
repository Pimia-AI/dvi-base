#!/bin/bash
# Saca la versión siguiente del módulo (v1, v2…) de lo que ya está en main, y espera a que quede registrada en el taller y
# en Pimia. Es el flujo «version» de Devia. No la instala en ningún sitio: eso se autoriza en el taller.
# Si se corta después de sacarla (se cierra Devia, se va la conexión), al repetirlo sigue esperando esa misma, sin sacar otra.
set -euo pipefail
ROOT="${CEZ_WORKTREE:+$CEZ_WORKTREE/../../../..}"; ROOT="$(cd "${ROOT:-.}" && pwd)"; WAIT="${KIT_RELEASE_WAIT:-600}"
VERTICAL="$(cat "$ROOT/.ai/cezar/vertical")"; PENDING="$ROOT/.ai/cezar/release.pending" # la etiqueta y la versión que había antes
fail() { echo "✗ $1"; exit 1; }
module_status() { # imprime: estado, versión registrada, último error
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1]+"/.ai/cezar/mcp.local.json","utf8")).mcpServers.dvi
    const key=JSON.parse(require("fs").readFileSync("module.json","utf8")).key
    fetch(s.url,{method:"POST",headers:{...s.headers,"content-type":"application/json",accept:"application/json, text/event-stream"},signal:AbortSignal.timeout(30000),
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_erp_module",arguments:{vertical:process.argv[2]}}})})
      .then(r=>r.text()).then(t=>{const m=JSON.parse(JSON.parse(t.slice(t.indexOf("{"))).result.content[0].text).modules.find(m=>m.entregable_key===key)
        console.log([m.status,m.registered?.version??0,m.last_attempt?.error_code??"-"].join(" "))}).catch(()=>process.exit(1))' "$ROOT" "$VERTICAL"
}
git fetch -q --tags origin
HEAD_SHA="$(git rev-parse origin/main)"
LAST="$(git ls-remote --tags --refs origin 'v*' | sed -nE 's#^([0-9a-f]+)\trefs/tags/v([0-9]+)$#\2#p' | sort -n | tail -1)"
TAG=""; BEFORE=""
if [ -n "$LAST" ] && [ "$(git rev-parse "v$LAST^{commit}")" = "$HEAD_SHA" ]; then
  [ ! -f "$PENDING" ] || read -r TAG BEFORE < "$PENDING"
  [ "$TAG" = "v$LAST" ] || fail "main no ha cambiado desde la v$LAST: no hay nada nuevo que sacar. ¿Falta fusionar algún PR?"
  echo "La $TAG ya estaba sacada. Sigo esperando a que se registre."
else
  OPEN="$(gh pr list --state open --json number,title -q '.[]|"  · PR \(.number): \(.title)"')"
  [ -z "$OPEN" ] || printf 'Ojo: estos PR siguen abiertos y NO entran en la versión:\n%s\n' "$OPEN"
  BUILD="$(gh run list --workflow dvi-image --commit "$HEAD_SHA" --branch main -L 1 --json status,conclusion -q '.[0]|.status+" "+.conclusion')"
  case "$BUILD" in "completed success") ;; "completed "*) fail "La imagen de main no construye en GitHub: arréglalo antes de sacar una versión.";; *) fail "GitHub todavía está construyendo main. Espera un minuto y repite.";; esac
  read -r _ BEFORE _ <<< "$(module_status)" || true; [ -n "${BEFORE:-}" ] || fail "No se pudo consultar el taller. No he sacado nada."
  TAG="v$(( ${LAST:-0} + 1 ))"
  echo "Saco la $TAG con: $(git log -1 --format=%s "$HEAD_SHA")"
  echo "$TAG $BEFORE" > "$PENDING"
  git push -q origin "$HEAD_SHA:refs/tags/$TAG"
fi
END=$((SECONDS + WAIT))
while [ $SECONDS -lt $END ]; do
  BUILD="$(gh run list --workflow dvi-image --branch "$TAG" -L 1 --json status,conclusion -q '.[0]|.status+" "+.conclusion' || true)"
  case "$BUILD" in "completed success"|"completed "|"") ;; "completed "*) fail "La $TAG no construye en GitHub: mira la pestaña Actions del repositorio.";; esac
  if NOW="$(module_status)"; then
    read -r STATE VERSION ERROR <<< "$NOW"
    if [ "$STATE" = registered ] && [ "$VERSION" -gt "$BEFORE" ]; then
      rm -f "$PENDING"; echo "✓ $TAG registrada en el taller y en Pimia."; echo "Para instalarla: https://dvi.taskai.work/verticales/$VERTICAL"; exit 0
    fi
    [ "$ERROR" = - ] || LAST_ERROR="$ERROR"
  fi
  sleep "${KIT_RELEASE_POLL:-10}"
done
fail "La $TAG está sacada, pero no aparece registrada${LAST_ERROR:+ ($LAST_ERROR)}. Míralo en https://dvi.taskai.work/verticales/$VERTICAL; no saques otra por esto."
