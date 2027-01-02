#!/bin/bash
# Prepara este Mac para programar los módulos de una vertical con Devia, conectada al taller de Pimia.
#   ./install.sh --access <fichero descargado del taller> [--vertical <clave>] [--folder ~/Pimia]
# Si la vertical aún no tiene repositorio, crea también el módulo y su repositorio privado. Lo pregunta, o se le da con
#   --module <clave en inglés> --repo <cuenta/nombre> [--yes, sin preguntas]
# --devia <carpeta> toma Devia de esa carpeta en vez de descargarla. Tiene que ser la misma versión: se comprueba igual.
# Se puede repetir, y así se pone al día: conserva el módulo y tus ajustes, y renueva Devia, las guías del agente («pimia-…») y los
# flujos del kit («quick-task» y «version»; para uno tuyo, usa otro nombre). No toca tu sesión de Claude ni la de GitHub.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; . "$HERE/versions.env"
ACCESS=""; VERTICAL=""; MODULE_KEY=""; WANTED_REPO=""; YES=0; DEVIA=""; FOLDER="$HOME/Pimia"; WORKSHOP_MCP="https://dvi-api.taskai.work/v1/mcp"; WORKSHOP="https://dvi.taskai.work"
while [ $# -gt 0 ]; do case "$1" in
  --access) ACCESS="${2:?}"; shift 2;; --vertical) VERTICAL="${2:?}"; shift 2;; --folder) FOLDER="${2:?}"; shift 2;;
  --module) MODULE_KEY="${2:?}"; shift 2;; --repo) WANTED_REPO="${2:?}"; shift 2;; --yes) YES=1; shift;; --devia) DEVIA="${2:?}"; shift 2;;
  -h|--help) sed -n '2,8p' "$0" | cut -c3-; exit 0;; *) echo "No conozco «$1». Usa --help."; exit 2;; esac; done
step() { printf '\n\033[1m%s\033[0m\n' "$1"; }; ok() { echo "  ✓ $1"; }; die() { echo "  ✗ $1" >&2; exit 1; }

step "1/6  Lo que hace falta en este Mac"
[ "$(uname -s)" = Darwin ] || die "De momento este instalador es solo para Mac."
missing=0; need() { echo "  ✗ $1"; missing=1; }
command -v git >/dev/null || need "Falta git. Ejecuta: xcode-select --install"
if command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>24||(a===24&&b>=22)?0:1)'; then ok "Node $(node -v)"; else need "Hace falta Node 24.22 o posterior: https://nodejs.org"; fi
if ! command -v docker >/dev/null; then need "Falta Docker Desktop: https://www.docker.com/products/docker-desktop"
elif docker info >/dev/null 2>&1; then ok "Docker en marcha"; else need "Docker está instalado, pero parado. Ábrelo."; fi
if ! command -v gh >/dev/null; then need "Falta GitHub CLI: https://cli.github.com"
elif gh auth status >/dev/null 2>&1; then ok "GitHub conectado"; else need "Conecta tu cuenta de GitHub: gh auth login"; fi
agent=0
if command -v claude >/dev/null && claude auth status 2>/dev/null | grep -q '"loggedIn": true'; then ok "Claude Code conectado"; agent=1; fi
if command -v codex >/dev/null && codex login status >/dev/null 2>&1; then ok "Codex conectado"; agent=1; fi
[ $agent = 1 ] || need "Hace falta un agente con la sesión iniciada: Claude Code (claude auth login) o Codex (codex login)"
[ $missing = 0 ] || die "Resuelve lo que está marcado con ✗ y vuelve a ejecutarlo."

step "2/6  Tu vertical en el taller"
KEYS="$HOME/.config/dvi"
if [ -z "$ACCESS" ]; then
  echo "  Descarga el acceso de tu agente en $WORKSHOP/acceso?action=issue"
  read -rp "  Arrastra aquí el fichero y pulsa Intro: " ACCESS; ACCESS="${ACCESS%"${ACCESS##*[![:space:]]}"}"; ACCESS="${ACCESS//\\ / }"
fi
[ -r "$ACCESS" ] || die "No puedo leer ese fichero. Si está en Descargas y macOS lo bloquea, muévelo a $KEYS con el Finder."
# La clave va por la entrada estándar: ni en la línea de órdenes ni en pantalla.
dvi() { # dvi <herramienta> <argumentos en JSON>  →  la respuesta del taller
  printf 'Authorization: Bearer %s' "$(tr -d '\r\n' < "$ACCESS")" | curl -sS -m 40 "$WORKSHOP_MCP" -H @- -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}" |
    node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{try{process.stdout.write(JSON.parse(t.slice(t.indexOf("{"))).result.content[0].text)}catch{}})'
}
WHOAMI="$(dvi whoami '{}')" || die "No se pudo hablar con el taller."
FOUND="$(printf '%s' "$WHOAMI" | VERTICAL="$VERTICAL" WORKSHOP="$WORKSHOP" node -e '
  const fail = message => { console.error("  ✗ " + message); process.exit(1) }
  let text = ""; process.stdin.on("data", d => text += d).on("end", () => {
    let me; try { me = JSON.parse(text) } catch { fail("El taller no reconoce ese acceso: puede estar caducado o retirado. Crea otro.") }
    if (!me.principal) fail("El taller no reconoce ese acceso: puede estar caducado o retirado. Crea otro.")
    const all = me.verticals ?? [], wanted = process.env.VERTICAL
    if (!all.length) fail(`El acceso «${me.principal.name}» no tiene permiso sobre ninguna vertical. Dáselo en ${process.env.WORKSHOP}/verticales/<clave>/conectar-agente`)
    const vertical = wanted ? all.find(v => v.clave === wanted) : all.length === 1 ? all[0] : fail("Ese acceso ve varias verticales. Elige con --vertical: " + all.map(v => v.clave).join(", "))
    if (!vertical) fail("Ese acceso no ve la vertical «" + wanted + "». Ve: " + all.map(v => v.clave).join(", "))
    const repos = (vertical.work_environments ?? []).filter(e => e.tipo === "repo").map(e => e.referencia.replace(/^github\.com\//, ""))
    const owner = me.principal.integrator?.pimia_integrator_name ?? ""
    if (!repos.length && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(owner)) fail("El taller no está enlazado con tu cuenta de Pimia. Enlázalo en el taller, en Mi cuenta → Conexiones → «Tu cuenta de Pimia», y repite esto.")
    if (!repos.length && [...vertical.name].length > 40) fail("El nombre de la vertical pasa de 40 caracteres, que es lo que admite el menú de Pimia. El nombre no se puede cambiar: crea otra vertical con uno más corto.")
    if (/["\\<>\t\n]/.test(vertical.name)) fail("El nombre de la vertical lleva comillas, barras u otros signos que Pimia no admite. El nombre no se puede cambiar: crea otra vertical sin ellos.")
    if (repos.length && !/^[\w.-]+\/[\w.-]+$/.test(repos[0])) fail("El repositorio que dice el taller no es válido.")
    console.log([vertical.clave, repos[0] ?? "-", owner || "-", vertical.name].join("\t"))
  })')" || exit 1
mkdir -p "$KEYS"; chmod 700 "$KEYS"
STORED="$KEYS/$(basename "$ACCESS")"
if [ ! "$ACCESS" -ef "$STORED" ]; then [ ! -e "$STORED" ] || cmp -s "$ACCESS" "$STORED" || die "Ya hay otro acceso con ese nombre en $KEYS."; (umask 077; cp "$ACCESS" "$STORED"); fi
chmod 600 "$STORED"
IFS=$'\t' read -r VERTICAL REPO OWNER NAME <<< "$FOUND"
[[ "$VERTICAL" =~ ^[A-Za-z0-9_-]+$ ]] || die "La clave de la vertical no es válida."
if [ "$REPO" = - ]; then ok "«${NAME}», sin repositorio todavía"; else ok "«${NAME}», con el repositorio $REPO"; fi

step "3/6  El módulo y la base"
clone_base() { [ -d "$1/.git" ] || { git clone -q https://github.com/Pimia-AI/dvi-base.git "$1"; git -C "$1" remote set-url --push origin no-push; }; }
. "$HERE/new-vertical.sh"; ACCESS="$STORED"
if [ "$REPO" = - ]; then
  REPO="$WANTED_REPO"; mkdir -p "$FOLDER/.kit"; T="$FOLDER/.kit/template"; clone_base "$T"
  git -C "$T" fetch -q origin; git -C "$T" checkout -qf --detach origin/main; BASE_LATEST="$(git -C "$T" rev-parse HEAD)"
  create_module "$T"; register_module
elif [ -f "$FOLDER/.kit/$VERTICAL.new" ]; then # se cortó entre vincular y dar de alta
  PLAN="$FOLDER/.kit/$VERTICAL.new"; IFS=$'\t' read -r MODULE_KEY REPO < "$PLAN"; register_module
fi
BASE_REF="$(gh variable get DVI_BASE_REF -R "$REPO" 2>/dev/null)" || die "Tu cuenta de GitHub no puede leer $REPO, o le falta la variable DVI_BASE_REF."
[[ "$BASE_REF" =~ ^[0-9a-f]{40}$ ]] || die "DVI_BASE_REF no es un commit completo."
MODULE="$FOLDER/$(basename "$REPO")"; KIT="$FOLDER/.kit/$(basename "$REPO")"; mkdir -p "$FOLDER" "$KIT"
if [ -d "$MODULE/.git" ]; then
  [ "$(git -C "$MODULE" config --get remote.origin.url | sed -E 's#^(https://|git@)github.com[:/]##; s#\.git$##')" = "$REPO" ] || die "$MODULE ya existe y es de otro repositorio."
  ok "El módulo ya estaba en $MODULE; no se cambia"
else gh repo clone "$REPO" "$MODULE" -- -q; ok "Módulo en $MODULE"; fi
rm -rf "$KIT/bin" "$KIT/skills"; cp -R "$HERE/bin" "$HERE/skills" "$KIT/"
# Las guías nombran las órdenes del kit y la copia de dvi-base de este módulo.
KIT="$KIT" node -e '
  const fs = require("fs"), { KIT } = process.env
  for (const name of fs.readdirSync(KIT + "/skills")) { const f = `${KIT}/skills/${name}/SKILL.md`; fs.writeFileSync(f, fs.readFileSync(f, "utf8").replaceAll("__KIT__", KIT)) }'
for use in check preview; do
  B="$KIT/base-$use"
  clone_base "$B"
  # La vista previa hace commits propios: se vuelve siempre a la base que usa el módulo.
  if [ "$(cat "$B/.base-ref" 2>/dev/null)" != "$BASE_REF" ]; then
    [ ! -d "$B/.in-use" ] || ! kill -0 "$(cat "$B/.in-use/pid" 2>/dev/null)" 2>/dev/null || die "Hay un encargo comprobándose o una vista previa abierta de este módulo. Espera a que acabe y repite."
    rm -rf "$B/node_modules/.package-lock.json"; git -C "$B" fetch -q origin; git -C "$B" checkout -qf --detach "$BASE_REF"; printf '.base-ref\n.module-deps\n.in-use/\n' >> "$B/.git/info/exclude"
    rm -f "$B/.module-deps"; echo "$BASE_REF" > "$B/.base-ref"
  fi
done
# Solo la primera vez o si cambia la base: `npm ci` vacía la carpeta, y puede haber un encargo comprobándose en ella.
packages() { [ -f "$1/node_modules/.package-lock.json" ] || (cd "$1" && npm ci --no-audit --no-fund --loglevel=error >/dev/null); }
packages "$KIT/base-check" & one=$!
packages "$KIT/base-preview" & two=$!
wait $one && wait $two || die "No se pudieron instalar las dependencias de dvi-base."
ok "Base preparada (${BASE_REF:0:7})"

step "4/6  Devia"
. "$HERE/devia.sh"; install_devia

step "5/6  Tu vertical dentro de Devia"
# Antes que nada, que git no vea la carpeta de Devia: dentro va la clave del taller.
EXCLUDE="$(git -C "$MODULE" rev-parse --path-format=absolute --git-common-dir)/info/exclude"; mkdir -p "$(dirname "$EXCLUDE")"
grep -qxF '.ai/cezar/' "$EXCLUDE" 2>/dev/null || echo '.ai/cezar/' >> "$EXCLUDE"
git -C "$MODULE" check-ignore -q .ai/cezar/mcp.local.json || die "No he podido proteger la carpeta de la clave. No sigo."
mkdir -p "$MODULE/.ai/cezar/workflows"
KEY_FILE="$STORED" URL="$WORKSHOP_MCP" DATA="$MODULE/.ai/cezar" KIT="$KIT" WORKFLOWS="$HERE/workflows" VERTICAL="$VERTICAL" node -e '
  const fs = require("fs"), { KEY_FILE, URL, DATA, KIT, WORKFLOWS, VERTICAL } = process.env
  const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")) } catch (e) { if (e.code === "ENOENT") return {}; throw e } }
  const write = (f, v, mode) => { fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n", { mode }); fs.chmodSync(f, mode) }
  const mcp = read(DATA + "/mcp.local.json")
  mcp.mcpServers = { ...mcp.mcpServers, dvi: { type: "http", url: URL, headers: { Authorization: "Bearer " + fs.readFileSync(KEY_FILE, "utf8").trim() } } }
  write(DATA + "/mcp.local.json", mcp, 0o600)
  const config = read(DATA + "/config.json")
  config.baseBranch ??= "main"
  config.startApp ??= { services: [`"${KIT}/bin/preview-module.sh"`], url: "http://127.0.0.1:7161/" }
  config.worktreeLifecycle ??= { afterCreate: [], beforeRemove: [] }
  const PREPARE = { id: "5b0f6c0e-7a52-4d0b-9c55-3f1d3a7e2b10", name: "Preparar la copia", command: `"${KIT}/bin/prepare-worktree.sh" {{ worktree_path }}`, timeoutSeconds: 30 }
  config.worktreeLifecycle.afterCreate = [PREPARE, ...config.worktreeLifecycle.afterCreate.filter(e => e.id !== PREPARE.id)]
  write(DATA + "/config.json", config, 0o600)
  write(DATA + "/vertical", VERTICAL + "\n", 0o644)
  for (const f of fs.readdirSync(WORKFLOWS)) write(DATA + "/workflows/" + f, fs.readFileSync(WORKFLOWS + "/" + f, "utf8").replaceAll("__KIT__", KIT).replaceAll("__VERTICAL__", VERTICAL), 0o644)'
for w in "$MODULE" "$MODULE"/.ai/cezar/worktrees/*/; do [ ! -f "$w/module.json" ] || "$KIT/bin/prepare-worktree.sh" "$w"; done
cez projects add "$MODULE" >/dev/null; ok "Proyecto, conexión con el taller, guías del agente, encargos y versiones, y vista previa"
# Lo general. El tono, solo si aquí no había nada. Y que las preguntas del agente esperen sin límite: Devia trae 15 minutos y,
# contestado después, el encargo ni se comprueba ni abre su PR. Si has puesto otra espera, se respeta.
CONFIG="$CEZ_DATA/config.json" FIRST=$FIRST node -e '
  const fs = require("fs"), f = process.env.CONFIG, before = fs.readFileSync(f, "utf8"), c = JSON.parse(before)
  if (process.env.FIRST === "1") c.systemPrompt ??= "Sé breve y explica en palabras los nombres técnicos."
  if ((c.resources?.idleTimeoutMinutes ?? 15) === 15) c.resources = { ...c.resources, idleTimeoutMinutes: 0 }
  const after = JSON.stringify(c, null, 2) + "\n"
  if (after !== before) fs.writeFileSync(f, after)'
[ $FIRST = 1 ] || ok "Ya la usabas: tus ajustes generales se quedan, y las preguntas del agente esperan sin límite si no habías puesto otra cosa"

step "6/6  Comprobación"
(cd "$MODULE" && "$KIT/bin/check-module.sh" | sed 's/^/  /') || die "El módulo no pasa sus comprobaciones. Devia está instalada, pero míralo antes de empezar."
printf '\n\033[1mListo.\033[0m '
[ $OPEN = 0 ] || printf 'Antes, sal de Devia (⌘Q; cerrar la ventana no basta) cuando no tenga nada en marcha: hasta entonces seguirás viendo el motor de antes.\n'
printf 'Abre Devia desde %s: ahí está «%s». Escribe lo que quieres y lánzalo; para sacar una versión, pulsa «+ Habilidad» y elige «version».\n' "$([ "$APPS" = /Applications ] && echo Aplicaciones || echo "$APPS")" "$(basename "$REPO")"
