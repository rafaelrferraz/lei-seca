#!/usr/bin/env bash
set -euo pipefail

FRONTEND_DIR="/home/rrferraz/lei-seca"
BACKEND_DIR="/home/rrferraz/lei-seca-api"
BACKUP_BRANCH="backup/pre-refactor-20261130"
BACKUP_COMMIT="2674746"
BACKEND_TAR="$FRONTEND_DIR/backups/lei-seca-api-pre-refactor-20261130.tar.gz"
D1_DUMP="$FRONTEND_DIR/backups/lei-seca-db-prod-20261130.sql"

echo "============================================================"
echo "  Lei Seca — Rollback Automatizado para Estado Pré-Refactor"
echo "============================================================"

if [[ ! -f "$BACKEND_TAR" ]]; then
    echo "ERRO: Backup do backend não encontrado em: $BACKEND_TAR" >&2
    exit 1
fi

echo "[1/2] Restaurando frontend e Tampermonkey v1.8 em $FRONTEND_DIR..."
cd "$FRONTEND_DIR" || exit 1
git rev-parse --verify "$BACKUP_BRANCH" >/dev/null 2>&1 || {
    echo "ERRO: Branch de backup '$BACKUP_BRANCH' não encontrada." >&2
    exit 1
}
git checkout -f "$BACKUP_BRANCH"
git reset --hard "$BACKUP_COMMIT"

echo "[2/2] Restaurando backend em $BACKEND_DIR a partir de $BACKEND_TAR..."
cd "$BACKEND_DIR" || exit 1
# Preserva .wrangler e node_modules caso existam, substituindo os arquivos de código/schema
tar -xzf "$BACKEND_TAR" -C "$BACKEND_DIR"

echo ""
echo "============================================================"
echo "  Rollback local concluído com sucesso!"
echo "============================================================"
echo ""
echo "1) Tampermonkey v1.8 restaurado pronto para reimportar:"
echo "   $FRONTEND_DIR/lei-seca-integracao.user.js"
echo ""
echo "2) Para republicar a versão antiga em produção (Cloudflare):"
echo "   cd $BACKEND_DIR || exit 1"
echo "   npx wrangler deploy"
echo ""
echo "   cd $FRONTEND_DIR || exit 1"
echo "   npx wrangler pages deploy public --project-name=lei-seca"
echo ""
echo "3) Caso também precise restaurar o dump do D1 de produção:"
echo "   (Somente se necessário — o schema da v2.0 é 100% retrocompatível)"
if [[ -f "$D1_DUMP" ]]; then
    echo "   Dump encontrado em: $D1_DUMP"
else
    echo "   Dump esperado em: $D1_DUMP"
fi
echo "   cd $BACKEND_DIR || exit 1"
echo "   npx wrangler d1 execute lei-seca-db --remote --file=$D1_DUMP"
echo ""
