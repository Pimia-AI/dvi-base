#!/bin/bash
# Último paso del flujo: sube la rama de la tarea y abre su PR con el título y el texto que dejó el agente.
set -euo pipefail
A="$CEZ_WORKTREE/../../artifacts/$CEZ_RUN_ID"
[ -z "$(git status --porcelain)" ] || { git add -A; git commit -qm "Cambios pendientes del encargo"; }
git fetch -q origin main
if git diff --quiet origin/main...HEAD; then echo "Este encargo no ha cambiado nada: no hace falta PR."; exit 0; fi
[ -s "$A/pr-title.txt" ] && [ -s "$A/pr.md" ] || { echo "El agente no dejó el título o el texto del PR."; exit 1; }
B="$(git branch --show-current)"; git push -u origin "$B"
gh pr view "$B" --json url -q .url 2>/dev/null || gh pr create --base main --head "$B" --title "$(head -1 "$A/pr-title.txt")" --body-file "$A/pr.md"
