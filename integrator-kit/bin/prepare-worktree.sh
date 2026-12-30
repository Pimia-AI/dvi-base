#!/bin/bash
# Prepara una copia de trabajo del módulo, y el módulo mismo. Lo llaman el instalador y Devia, al crear cada copia.
set -euo pipefail
KIT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$1"; [ -f module.json ] || exit 0
# Antes de «Start app», Devia lanza `npm install` si node_modules está vacío, y en un módulo suelto eso falla siempre: sus
# paquetes viven en dvi-base. Con este aviso dentro, se lo salta.
git check-ignore -q node_modules/x || { echo "node_modules no está en el .gitignore del módulo."; exit 1; }
mkdir -p node_modules
echo "Vacío a propósito: las dependencias de este módulo las pone el kit, en su copia de dvi-base." > node_modules/LEEME.txt
# Las guías del kit, donde las buscan Claude Code y Codex. Son enlaces: al poner el kit al día cambian todas a la vez. Git no los ve.
EXCLUDE="$(git rev-parse --path-format=absolute --git-common-dir)/info/exclude"; mkdir -p "$(dirname "$EXCLUDE")"
for at in .claude/skills .agents/skills; do
  grep -qxF "/$at/pimia-*" "$EXCLUDE" 2>/dev/null || echo "/$at/pimia-*" >> "$EXCLUDE"
  mkdir -p "$at"
  for old in "$at"/pimia-*; do [ ! -L "$old" ] || rm "$old"; done
  for guide in "$KIT"/skills/pimia-*; do [ -e "$at/$(basename "$guide")" ] || ln -s "$guide" "$at/"; done
done
