# Vertical sin repositorio: crea el módulo desde la plantilla, su repositorio privado, y lo vincula y da de alta en el taller.
# Lo carga install.sh. Lo elegido queda en $PLAN hasta terminar: si se corta, al repetirlo sigue por donde iba.
# Entra con VERTICAL, NAME, OWNER, ACCESS, FOLDER, BASE_LATEST; sale con REPO puesto.

ask() { # ask <variable> <pregunta> [valor por defecto]
  local answer=""; [ $YES = 0 ] || { [ -n "${3:-}" ] || die "Con --yes hay que dar también --module."; printf -v "$1" '%s' "$3"; return; }
  read -rp "  $2${3:+ [$3]}: " answer || die "Sin respuesta."; printf -v "$1" '%s' "${answer:-${3:-}}"
}

create_module() {
  local base="$1" login; login="$(gh api user -q .login)" || die "No puedo leer tu cuenta de GitHub."
  PLAN="$FOLDER/.kit/$VERTICAL.new"; mkdir -p "$FOLDER/.kit"
  if [ -f "$PLAN" ]; then IFS=$'\t' read -r MODULE_KEY REPO < "$PLAN"; ok "Sigo con lo que quedó a medias: $MODULE_KEY en $REPO"
  else
    echo "  «${NAME}» todavía no tiene módulo ni repositorio. Los creo ahora."
    while :; do
      [ -n "$MODULE_KEY" ] || ask MODULE_KEY "Clave del módulo, en inglés (por ejemplo bike-rentals). No se podrá cambiar"
      if [[ "$MODULE_KEY" =~ ^[a-z][a-z0-9-]{0,38}[a-z0-9]$ ]]; then break; fi
      [ $YES = 0 ] || die "La clave solo lleva minúsculas, cifras y guiones, de 2 a 40."
      echo "  Solo minúsculas, cifras y guiones, de 2 a 40, empezando por una letra."; MODULE_KEY=""
    done
    [ -n "$REPO" ] || ask REPO "Repositorio de GitHub que se creará, privado" "$login/$VERTICAL"
    [[ "$REPO" =~ ^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+$ ]] || die "El repositorio va como cuenta/nombre."
    ! gh repo view "$REPO" --json name >/dev/null 2>&1 || die "$REPO ya existe. Elige otro nombre con --repo: no quiero pisar nada."
    [ ! -e "$FOLDER/$(basename "$REPO")" ] || die "$FOLDER/$(basename "$REPO") ya existe. Elige otro nombre con --repo."
    if [ $YES = 0 ]; then
      local sure; printf '\n  Módulo      %s, de %s\n  Repositorio %s (privado)\n' "$MODULE_KEY" "$OWNER" "$REPO"
      read -rp "  ¿Lo creo? [s/N]: " sure; [[ "$sure" =~ ^[sS] ]] || die "No he creado nada."
    fi
    printf '%s\t%s\n' "$MODULE_KEY" "$REPO" > "$PLAN"
  fi
  local dir; dir="$FOLDER/$(basename "$REPO")"
  if [ ! -d "$dir/.git" ]; then
    local made="$base/examples/$MODULE_KEY" log; rm -rf "$made" "$dir.tmp"
    log="$(cd "$base" && node packages/module/bin/new-module.mjs "$MODULE_KEY" --owner "$OWNER" --name "$NAME" --no-install)" \
      || { rm -f "$PLAN"; die "No se pudo crear el módulo: $(printf '%s' "$log" | tail -1)"; }
    mv "$made" "$dir.tmp"
    git -C "$dir.tmp" init -q -b main; git -C "$dir.tmp" remote add origin "https://github.com/$REPO.git"; git -C "$dir.tmp" add -A
    local who=(); [ -n "$(git config --global user.email || true)" ] || who=(-c "user.name=$login" -c "user.email=$login@users.noreply.github.com")
    git -C "$dir.tmp" ${who[@]+"${who[@]}"} commit -qm "Módulo «${NAME}», creado con dvi-base"
    mv "$dir.tmp" "$dir"
  fi
  ok "Módulo $MODULE_KEY creado en $dir"
  gh repo view "$REPO" --json name >/dev/null 2>&1 || gh repo create "$REPO" --private --description "Módulo de Pimia: $NAME" >/dev/null || die "GitHub no ha dejado crear $REPO."
  # Antes de subir: la construcción de la imagen lee esta variable.
  gh variable get DVI_BASE_REF -R "$REPO" >/dev/null 2>&1 || gh variable set DVI_BASE_REF -R "$REPO" -b "$BASE_LATEST" >/dev/null
  git -C "$dir" push -q -u origin main || die "No se pudo subir el módulo a $REPO. Comprueba «gh auth setup-git» y repite."
  ok "Repositorio $REPO"
}

register_module() {
  local dir commit answer state opened=0 tries=0 url; dir="$FOLDER/$(basename "$REPO")"
  commit="$(git -C "$dir" rev-parse origin/main)"
  while :; do
    answer="$(dvi vincular "$(V="$VERTICAL" R="$REPO" C="$commit" node -p 'JSON.stringify({vertical:process.env.V,entorno_tipo:"repo",referencia:"github.com/"+process.env.R,detalle:process.env.C,papel:"modulo_pimia"})')")"
    state="$(printf '%s' "$answer" | W="$WORKSHOP" R="$REPO" node -e '
      let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{let a;try{a=JSON.parse(t)}catch{return console.log("error\tEl taller no contestó bien.")}
        if(!a.error)return console.log("ok\t")
        const own=a.detalle?.person_url,url=own?.startsWith(process.env.W+"/")?own:process.env.W+"/cuenta/github/acceso?repository="+encodeURIComponent(process.env.R)
        console.log(a.error==="cuenta_no_enlazada"?"wait\t"+url:"error\t"+(a.message??a.error))})')"
    case "$state" in
      ok*) break;;
      wait*) url="${state#*$'\t'}"
        if [ $opened = 0 ]; then opened=1
          printf '\n  \033[1mAhora te toca a ti:\033[0m deja que el taller lea el repositorio. Te abro la página:\n  %s\n  En GitHub marca «%s» y pulsa «Save»; al volver al taller, confirma que es tuyo. Yo espero.\n' "$url" "$(basename "$REPO")"
          open "$url" 2>/dev/null || true
        fi
        tries=$((tries + 1)); [ $tries -lt 90 ] || die "Todavía no hay acceso. Cuando lo des, repite el instalador: seguirá por aquí."
        sleep 10;;
      *) die "El taller no deja vincular el repositorio: ${state#*$'\t'}";;
    esac
  done
  ok "Repositorio vinculado en el taller"
  answer="$(dvi registrar_entregable "$(V="$VERTICAL" K="$MODULE_KEY" N="$NAME" node -p 'JSON.stringify({vertical:process.env.V,accion:"alta",tipo:"modulo_backend",clave:process.env.K,nombre:process.env.N})')")"
  state="$(printf '%s' "$answer" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{try{const a=JSON.parse(t);console.log(a.error?(a.message??a.error):"ok")}catch{console.log("respuesta no válida")}})')"
  [ "$state" = ok ] || die "El taller no deja dar de alta el módulo: $state"
  rm -f "$PLAN"; ok "Módulo dado de alta en el taller"
}
