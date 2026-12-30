#!/bin/bash
# Recorre el flujo «version» con un repositorio, un GitHub y un taller simulados.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; S=""; trap '[ -z "$S" ] || kill $S 2>/dev/null; rm -rf "$T"' EXIT; mkdir -p "$T/bin"
fail() { echo "FALLA: $1"; exit 1; }; G=(git -C "$T/m" -c user.name=p -c user.email=p@example.invalid)
git init -q --bare -b main "$T/hub.git"; git init -q -b main "$T/m"; echo '{"key":"lab"}' > "$T/m/module.json"; "${G[@]}" add .; "${G[@]}" commit -qm uno; "${G[@]}" remote add origin "$T/hub.git"; "${G[@]}" push -q -u origin main
# El taller simulado registra tantas versiones como etiquetas haya.
cat > "$T/dvi.mjs" <<'J'
import http from 'node:http'; import { execFileSync } from 'node:child_process'; import fs from 'node:fs'
const [hub, port] = process.argv.slice(2)
http.createServer((q, r) => { q.resume(); q.on('end', () => {
  const n = fs.existsSync(hub + '/stuck') ? 1 : execFileSync('git', ['-C', hub, 'tag']).toString().split('\n').filter(Boolean).length
  const text = JSON.stringify({ modules: [{ entregable_key: 'lab', status: n ? 'registered' : 'no_version', registered: n ? { version: n } : null, last_attempt: null }] })
  r.end(JSON.stringify({ result: { content: [{ type: 'text', text }] } })) }) }).listen(0, '127.0.0.1', function () { fs.writeFileSync(port, String(this.address().port)) })
J
node "$T/dvi.mjs" "$T/hub.git" "$T/port" & S=$!; while [ ! -s "$T/port" ]; do sleep 0.1; done
mkdir -p "$T/m/.ai/cezar"; echo .ai/ >> "$T/m/.git/info/exclude"; echo lab > "$T/m/.ai/cezar/vertical"
echo "{\"mcpServers\":{\"dvi\":{\"url\":\"http://127.0.0.1:$(cat "$T/port")/\",\"headers\":{}}}}" > "$T/m/.ai/cezar/mcp.local.json"
printf '#!/bin/bash\ncase "$1" in pr) cat "%s/prs" 2>/dev/null;; run) cat "%s/build";; esac\n' "$T" "$T" > "$T/bin/gh"; chmod +x "$T/bin/gh"
"${G[@]}" worktree add -q "$T/m/.ai/cezar/worktrees/x" -b tarea
rel() { (cd "$T/m/.ai/cezar/worktrees/x" && CEZ_WORKTREE="$PWD" PATH="$T/bin:$PATH" KIT_RELEASE_WAIT=3 KIT_RELEASE_POLL=1 "$HERE/bin/release.sh") >"$T/o" 2>&1; }
tags() { git -C "$T/hub.git" tag | tr '\n' ' '; }
echo "in_progress " > "$T/build"; rel && fail "no esperó a main"; [ -z "$(tags)" ] || fail "etiquetó sin construir"; echo "main sin construir, no saca nada: bien"
echo "completed failure" > "$T/build"; rel && fail "main roto"; [ -z "$(tags)" ] || fail "etiquetó main roto"; echo "main roto, no saca nada: bien"
echo "completed success" > "$T/build"; echo "  · PR 7: algo" > "$T/prs"; rel || { cat "$T/o"; fail "v1"; }; [ "$(tags)" = "v1 " ] && grep -q "PR 7" "$T/o" || fail "v1"; echo "v1 y aviso de PR abiertos: bien"
rel && fail "repitió"; [ "$(tags)" = "v1 " ] && grep -q "no ha cambiado" "$T/o" || fail "repitió"; echo "sin cambios, no repite: bien"
for i in 2 3 4 5 6 7 8 9 10; do "${G[@]}" commit -q --allow-empty -m "c$i"; "${G[@]}" push -q origin main; rel || { cat "$T/o"; fail "v$i"; }; done; tags | grep -q "v10 " || fail "v10"; echo "llega a la v10 en orden: bien"
touch "$T/hub.git/stuck"; "${G[@]}" commit -q --allow-empty -m fin; "${G[@]}" push -q origin main; rel && fail "dio por buena una sin registrar"; grep -q "no aparece registrada" "$T/o" || { cat "$T/o"; fail "sin registrar"; }; echo "si no se registra, lo dice: bien"
rel && fail "dio por buena una sin registrar"; grep -q "ya estaba sacada" "$T/o" && [ "$(tags | wc -w)" -eq 11 ] || { cat "$T/o"; fail "al repetir sacó otra"; }
rm "$T/hub.git/stuck"; rel && grep -q "v11 registrada" "$T/o" && [ "$(tags | wc -w)" -eq 11 ] || { cat "$T/o"; fail "no la retomó"; }; rel && fail "repitió"; grep -q "no ha cambiado" "$T/o" || fail "repitió"; echo "si se corta esperando, la retoma sin sacar otra: bien"
