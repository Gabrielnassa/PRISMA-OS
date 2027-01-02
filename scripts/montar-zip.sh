#!/usr/bin/env bash
# Monta o prisma-hostinger.zip a partir do último commit: só o que o site precisa para
# rodar na Hostinger, mais o COMECE-AQUI.html, que guia a instalação.
#   uso: scripts/montar-zip.sh [ARQUIVO.zip]
set -euo pipefail
saida=$(realpath -m "${1:-prisma-hostinger.zip}")
cd "$(git rev-parse --show-toplevel)"
rm -f "$saida"
git archive --format=zip -o "$saida" \
  --add-virtual-file=COMECE-AQUI.html:"$(git show HEAD:hostinger/COMECE-AQUI.html)" \
  --add-virtual-file=.env.example:"$(git show HEAD:hostinger/modelo.env)" \
  HEAD -- package.json package-lock.json next.config.ts postcss.config.mjs tsconfig.json public db src docs/HOSTINGER.md
echo "Pronto: $saida"
