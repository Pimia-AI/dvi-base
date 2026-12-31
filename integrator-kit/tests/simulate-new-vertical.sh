#!/bin/bash
# Recorre una vertical nueva con un taller y un GitHub simulados: no crea nada fuera de una carpeta temporal.
#   tests/simulate-new-vertical.sh <carpeta con devia-engine.tgz y devia-mac.zip>
# Comprueba la espera del permiso, un corte a medias y que se pueda repetir.
set -euo pipefail
DEVIA_DIR="$(cd "${1:?Falta la carpeta con Devia: pimia/dist/release de su repositorio}" && pwd)"; HERE="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "$T/apps/Devia.app" 2>/dev/null || true; rm -rf "$T"' EXIT; mkdir -p "$T/bin" "$T/hub" "$T/home" "$T/cezar" "$T/apps"
REAL_CURL="$(command -v curl)"; REAL_HOME="$HOME"; echo clave-simulada > "$T/access"; echo 0 > "$T/links"
cat > "$T/bin/gh" <<S
#!/bin/bash
echo "\$*" >> "$T/gh.log"
case "\$1 \$2" in
  "auth status") exit 0;; "api user") echo prueba;;
  "repo view") [ -d "$T/hub/\$3.git" ];;
  "repo create") mkdir -p "$T/hub/\$3.git"; git init -q --bare -b main "$T/hub/\$3.git";;
  "variable get") cat "$T/var" 2>/dev/null;; "variable set") echo "\${@: -1}" > "$T/var";;
  *) echo "gh simulado: \$*" >&2; exit 1;;
esac
S
cat > "$T/bin/curl" <<S
#!/bin/bash
case "\$*" in *dvi-api.taskai.work*) ;; *) exec "$REAL_CURL" "\$@";; esac
cat >/dev/null; a="\$*"; echo "\$a" | grep -oE '"name":"(whoami|vincular|registrar_entregable)".*' >> "$T/dvi.log"
say() { node -e 'console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{content:[{type:"text",text:process.argv[1]}]}}))' "\$1"; }
case "\$a" in
  *'"name":"whoami"'*) R='[]'; [ ! -f "$T/linked" ] || R='[{"tipo":"repo","referencia":"github.com/prueba/lab-nueva"}]'
    say '{"principal":{"name":"p","integrator":{"pimia_integrator_name":"demo-integrator"}},"verticals":[{"clave":"lab-nueva","name":"Alquiler de bicis","work_environments":'"\$R"'}]}';;
  *'"name":"vincular"'*) n=\$((\$(cat "$T/links")+1)); echo \$n > "$T/links"
    if [ \$n -lt 2 ]; then say '{"error":"cuenta_no_enlazada","message":"x","detalle":{"person_url":"https://malo.example/robar"}}'; else touch "$T/linked"; say '{"id":"v"}'; fi;;
  *'"name":"registrar_entregable"'*) if [ ! -f "$T/cut" ]; then touch "$T/cut"; say '{"error":"x","message":"corte simulado"}'; else say '{"id":"e"}'; fi;;
esac
S
printf '#!/bin/bash\necho "$1" >> "%s/open.log"\n' "$T" > "$T/bin/open"; printf '#!/bin/bash\necho '"'"'"loggedIn": true'"'"'\n' > "$T/bin/claude"; chmod +x "$T"/bin/*
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$T/hub/prueba/.insteadOf" GIT_CONFIG_VALUE_0="https://github.com/prueba/"
export DOCKER_HOST="${DOCKER_HOST:-$(docker context inspect -f '{{.Endpoints.docker.Host}}')}" npm_config_cache="$REAL_HOME/.npm"
run() { HOME="$T/home" CEZ_HOME="$T/cezar" DEVIA_APPS="$T/apps" PATH="$T/bin:$PATH" "$HERE/install.sh" --access "$T/access" --devia "$DEVIA_DIR" --folder "$T/Pimia" "$@"; }
fail() { echo "FALLA: $1"; exit 1; }
printf 'Mal Nombre\nbike-rentals\n\nn\n' | run >"$T/o0" 2>&1 && fail "siguió sin permiso"; grep -q "No he creado nada" "$T/o0" || { cat "$T/o0"; fail "respuesta «no»"; }; [ ! -d "$T/hub/prueba" ] || fail "creó el repositorio sin permiso"; echo "dice que no y no crea nada: bien"
printf 'bike-rentals\n\ns\n' | run >"$T/o1" 2>&1 && fail "el corte no se notó"; grep -q "corte simulado" "$T/o1" || { cat "$T/o1"; fail "primer intento"; }; echo "corte a medias, avisado: bien"
grep -q "^https://dvi.taskai.work/cuenta/github/acceso" "$T/open.log" || fail "abrió una dirección que no es del taller"; echo "solo abre páginas del taller: bien"
run >"$T/o2" 2>&1 </dev/null || { cat "$T/o2"; fail "no se pudo reanudar"; }; echo "se reanuda sin preguntar: bien"
[ "$(grep -c '^repo create' "$T/gh.log")" = 1 ] || fail "creó dos repositorios"
M="$T/Pimia/lab-nueva"; node -e 'const m=require(process.argv[1]);if(m.key!=="bike-rentals"||m.owner!=="demo-integrator"||m.name!=="Alquiler de bicis")process.exit(1)' "$M/module.json" || fail "module.json"
[ -z "$(git -C "$M" status --porcelain)" ] && [ "$(git -C "$M" rev-parse HEAD)" = "$(git -C "$T/hub/prueba/lab-nueva.git" rev-parse main)" ] || fail "no está todo subido"
! git -C "$M" ls-files | grep -E '^\.ai/|local\.env' || fail "subió algo privado"; ! grep -q clave-simulada "$T/o1" "$T/o2" "$T/dvi.log" || fail "enseñó la clave"
[ ! -f "$T/Pimia/.kit/lab-nueva.new" ] || fail "dejó el plan"; echo "módulo, repositorio y taller cuadran: bien"
[ -d "$T/apps/Devia.app" ] || fail "no puso la aplicación"
# Las guías: enlazadas para Claude Code y para Codex, con las rutas de este Mac puestas, y sin que git las vea (se ha mirado arriba).
for at in .claude .agents; do for g in "$HERE"/skills/*/; do f="$M/$at/skills/$(basename "$g")/SKILL.md"; [ -s "$f" ] && ! grep -q __KIT__ "$f" || fail "guía $(basename "$g") en $at"; done; done
[ -z "$(cat "$M"/.claude/skills/*/SKILL.md | grep -oE "$T/Pimia/[^\`\") ]*" | sort -u | while read -r f; do [ -e "$f" ] || echo "$f"; done | tee "$T/lost")" ] || { cat "$T/lost"; fail "una guía nombra algo que no está"; }
[ "$(git -C "$M" ls-files .claude .agents)" = "" ] || fail "subió las guías"; echo "las guías del agente están puestas y lo que nombran existe: bien"
wait_of() { node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).resources.idleTimeoutMinutes' "$T/cezar/config.json"; }; set_wait() { node -e 'const fs=require("fs"),[f,v]=process.argv.slice(1),c=JSON.parse(fs.readFileSync(f,"utf8"));c.resources.idleTimeoutMinutes=Number(v);fs.writeFileSync(f,JSON.stringify(c))' "$T/cezar/config.json" "$1"; }
[ "$(wait_of)" = 0 ] || fail "las preguntas del agente caducan"; grep -q "la vertical «lab-nueva»" "$M/.ai/cezar/workflows/quick-task.yaml" && ! grep -rq "__[A-Z]*__" "$M/.ai/cezar/workflows" || fail "el encargo no dice qué vertical mirar"; echo "las preguntas esperan sin límite y el encargo mira lo acordado: bien"
set_wait 30 # una espera puesta por la persona
rm "$M/.claude/skills/pimia-screens"; ln -s /no/existe "$M/.agents/skills/pimia-old" # como si vinieran de un kit anterior
run >"$T/o3" 2>&1 </dev/null && grep -q "ya estaba en" "$T/o3" || { cat "$T/o3"; fail "tercera vez"; }; [ -s "$M/.claude/skills/pimia-screens/SKILL.md" ] && [ ! -L "$M/.agents/skills/pimia-old" ] || fail "no puso al día las guías"; [ "$(wait_of)" = 30 ] || fail "cambió la espera que había puesto la persona"; echo "se puede repetir, y pone al día las guías: bien"
sed -n '/2\/6/,$p' "$T/o2"
