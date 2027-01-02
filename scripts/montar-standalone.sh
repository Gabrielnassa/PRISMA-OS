#!/usr/bin/env bash
# Monta o site como a hospedagem Node.js da Hostinger: ela embrulha o next.config para
# usar output "standalone" e roda só essa saída mínima. Serve para testar antes de enviar.
#   uso: scripts/montar-standalone.sh PASTA_DO_PROJETO PASTA_DE_SAIDA
# A pasta do projeto é alterada: use uma cópia ou o zip descompactado, com npm ci já feito.
set -euo pipefail
projeto=$(realpath "$1")
saida=$(realpath -m "$2")
[ ! -e "$projeto/.git" ] || { echo "Use uma cópia: este script troca o next.config.ts." >&2; exit 1; }
cd "$projeto"
if [ ! -f next.config.user.ts ]; then
  mv next.config.ts next.config.user.ts
  printf 'import user from "./next.config.user";\n\nexport default { ...user, output: "standalone" as const };\n' > next.config.ts
fi
npm run build
mkdir -p "$saida"
cp -a .next/standalone/. "$saida/"
cp -a .next/static "$saida/.next/static"
cp -a public "$saida/public"
echo "Pronto: node $saida/server.js"
