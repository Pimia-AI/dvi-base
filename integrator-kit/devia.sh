# Devia: el motor y la aplicación, en las versiones de versions.env. Lo carga install.sh.
# Entra con DEVIA (carpeta de la que tomarla, o vacío para descargarla) y KIT, donde deja el registro de npm.
# Sale con CEZ_DATA, FIRST (1 si en este Mac no había ajustes de antes), APPS (dónde ha quedado la aplicación), OPEN (1 si está
# abierta, y hay que cerrarla para que use el motor nuevo) y la orden cez.

get() { # get <fichero> <suma>  →  lo deja en $T, comprobado
  if [ -n "$DEVIA" ]; then cp "$DEVIA/$1" "$T/$1" || die "No está $1 en $DEVIA."
  else curl -fsSL --retry 2 -o "$T/$1" "$DEVIA_FILES/$1" || die "No se pudo descargar Devia de $DEVIA_FILES. Comprueba la conexión y repite."; fi
  echo "$2  $T/$1" | shasum -a 256 -c - >/dev/null 2>&1 || die "$1 no es el fichero esperado. No se instala."
}
at_least() { # at_least <versión> <mínima>, comparando sus números
  node -e 'const [a,b]=process.argv.slice(1).map(v=>v.match(/\d+/g).map(Number));for(let i=0;i<Math.max(a.length,b.length);i++){const d=(a[i]??0)-(b[i]??0);if(d)process.exit(d>0?0:1)}' "$1" "$2"
}
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
is_open() { pgrep -aqf "$1/Contents/MacOS/"; } # con -a, también si esto se ha lanzado desde ella
cez() { node "$VERSIONS/current/$ENTRY" "$@"; }

install_devia() {
  # macOS bloquea una aplicación sin firma de Apple que venga del navegador o de AirDrop. Bajada aquí, no lleva esa marca.
  ! xattr -p com.apple.quarantine "$DEVIA/devia-mac.zip" >/dev/null 2>&1 || die "Esa carpeta ha llegado por el navegador o por AirDrop, y macOS no dejaría abrir Devia. Repítelo sin --devia para descargarla desde aquí."
  CEZ_DATA="${CEZ_HOME:-$HOME/.cezar}"; FIRST=1; [ ! -e "$CEZ_DATA/config.json" ] || FIRST=0
  VERSIONS="$CEZ_DATA/versions"; PACKAGE="node_modules/@open-mercato/cezar"; ENTRY="$PACKAGE/dist/index.js"
  T="$(mktemp -d)"; STAGING="$VERSIONS/.staging-kit-$$"; trap 'rm -rf "$T" "$STAGING"' EXIT
  # El motor. Los de antes no se borran: se vuelve a ellos en Devia, en el menú Versiones.
  NOW="$(node -p 'require(process.argv[1]).version' "$VERSIONS/current/$PACKAGE/package.json" 2>/dev/null || true)"
  if [ -n "$NOW" ] && at_least "$NOW" "$DEVIA_ENGINE"; then ok "El motor ya estaba al día ($NOW)"; else
    if [ ! -f "$VERSIONS/$DEVIA_ENGINE/$ENTRY" ]; then
      get devia-engine.tgz "$DEVIA_ENGINE_SHA256"; mkdir -p "$STAGING"
      npm install --prefix "$STAGING" --omit=dev --no-audit --no-fund --no-package-lock --loglevel=error "$T/devia-engine.tgz" >"$KIT/engine.log" 2>&1 \
        && [ -f "$STAGING/$ENTRY" ] || { tail -20 "$KIT/engine.log"; die "No se pudo instalar el motor de Devia."; }
      printf '{"version":"%s","source":"local","installedAt":"%s"}\n' "$DEVIA_ENGINE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STAGING/.cezar-install.json"
      rm -rf "${VERSIONS:?}/$DEVIA_ENGINE"; mv "$STAGING" "$VERSIONS/$DEVIA_ENGINE"
    fi
    ln -sfn "$DEVIA_ENGINE" "$VERSIONS/current"; ok "Motor $DEVIA_ENGINE${NOW:+. El de antes, $NOW, sigue en el menú Versiones}"
  fi
  # La aplicación. Va con firma local, que macOS no puede comprobar: lo que responde de ella es la suma de versions.env.
  APPS="${DEVIA_APPS:-/Applications}"; [ -w "$APPS" ] || { APPS="$HOME/Applications"; mkdir -p "$APPS"; }
  APP="$APPS/Devia.app"; HAVE="$(defaults read "$APP/Contents/Info" CFBundleVersion 2>/dev/null || true)"
  if [ -n "$HAVE" ] && at_least "$HAVE" "$DEVIA_APP"; then ok "La aplicación ya estaba al día ($HAVE)"
  elif [ -n "$HAVE" ] && is_open "$APP"; then ok "Devia está abierta, así que se queda la aplicación que tienes ($HAVE). Para ponerla al día, sal de ella (⌘Q; cerrar la ventana no basta) y repite esto."
  else
    get devia-mac.zip "$DEVIA_APP_SHA256"; ditto -x -k "$T/devia-mac.zip" "$T/app"
    codesign --verify --deep --strict "$T/app/Devia.app" 2>/dev/null || die "La aplicación ha llegado dañada. No se instala."
    rm -rf "$APPS/.Devia-kit.app"; ditto "$T/app/Devia.app" "$APPS/.Devia-kit.app"; rm -rf "$APP"; mv "$APPS/.Devia-kit.app" "$APP"
    ok "Aplicación $DEVIA_APP en $APPS"
  fi
  # Al cambiar una aplicación por otra, macOS sigue con lo que sabía de la anterior: sin esto, los enlaces devia:// de la web no la abrirían.
  "$LSREGISTER" -f "$APP" 2>/dev/null || true
  OPEN=0; ! is_open "$APP" || OPEN=1
}
