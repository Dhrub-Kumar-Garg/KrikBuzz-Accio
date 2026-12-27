#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="${BACKUP_DIR}/krikbuzz-${PGDATABASE:-krikbuzz}-${TIMESTAMP}.dump"
CHECKSUM_FILE="${TARGET_FILE}.sha256"

mkdir -p "${BACKUP_DIR}"

echo "[backup] Starting pg_dump to ${TARGET_FILE}"
pg_dump --format=custom --compress=6 --no-owner --no-acl --file="${TARGET_FILE}"

echo "[backup] Verifying archive table of contents"
pg_restore --list "${TARGET_FILE}" > /dev/null

sha256sum "${TARGET_FILE}" > "${CHECKSUM_FILE}"
SIZE_BYTES="$(wc -c < "${TARGET_FILE}")"
echo "[backup] Completed (${SIZE_BYTES} bytes), checksum written to ${CHECKSUM_FILE}"

echo "[backup] Pruning backups older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -type f \( -name 'krikbuzz-*.dump' -o -name 'krikbuzz-*.dump.sha256' \) -mtime +"${RETENTION_DAYS}" -delete

echo "[backup] Current backups:"
ls -lh "${BACKUP_DIR}"
