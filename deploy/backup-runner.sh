#!/bin/sh
set -eu

DATA_DIR="${FTA_DATA_DIR:-/data}"
BACKUP_DIR="${FTA_BACKUP_DIR:-/backups}"
RETENTION_DAYS="${FTA_BACKUP_RETENTION_DAYS:-14}"
IF_STALE_SEC=""

if [ "${1:-}" = "--if-stale" ] && [ -n "${2:-}" ]; then
  IF_STALE_SEC="$2"
fi

mkdir -p "$BACKUP_DIR" "$DATA_DIR/_meta"

# Skip if a fresh verified backup already exists within the stale window
if [ -n "$IF_STALE_SEC" ]; then
  LATEST_FILE="$(ls -1t "$BACKUP_DIR"/tradepilot-data-*.tar.gz 2>/dev/null | head -n 1 || true)"
  if [ -n "$LATEST_FILE" ]; then
    NOW_EPOCH="$(date +%s)"
    FILE_EPOCH="$(date -r "$LATEST_FILE" +%s 2>/dev/null || stat -c %Y "$LATEST_FILE" 2>/dev/null || echo 0)"
    AGE_SEC=$((NOW_EPOCH - FILE_EPOCH))
    if [ "$AGE_SEC" -lt "$IF_STALE_SEC" ]; then
      echo "[backup] Latest backup $(basename "$LATEST_FILE") is ${AGE_SEC}s old (< ${IF_STALE_SEC}s), skipping."
      exit 0
    fi
  fi
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="tradepilot-data-${STAMP}.tar.gz"
TMP_ARCHIVE="${BACKUP_DIR}/.${ARCHIVE_NAME}.tmp"
FINAL_ARCHIVE="${BACKUP_DIR}/${ARCHIVE_NAME}"
CHECKSUM_FILE="${FINAL_ARCHIVE}.sha256"

# Archive local File Workspace DB atomically (exclude transient .tmp files)
tar -C "$DATA_DIR" --exclude='*.tmp' -czf "$TMP_ARCHIVE" .

# Verify archive integrity before promoting
tar -tzf "$TMP_ARCHIVE" >/dev/null
mv "$TMP_ARCHIVE" "$FINAL_ARCHIVE"

# Compute SHA-256 checksum (works on both Alpine/Linux sha256sum and macOS shasum)
if command -v sha256sum >/dev/null 2>&1; then
  SHA256="$(sha256sum "$FINAL_ARCHIVE" | awk '{print $1}')"
else
  SHA256="$(shasum -a 256 "$FINAL_ARCHIVE" | awk '{print $1}')"
fi
printf '%s  %s\n' "$SHA256" "$ARCHIVE_NAME" > "$CHECKSUM_FILE"

SIZE_BYTES="$(wc -c < "$FINAL_ARCHIVE" | tr -d ' ')"

# Prune backups older than retention window
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'tradepilot-data-*.tar.gz' -o -name 'tradepilot-data-*.tar.gz.sha256' \) -mtime +"$RETENTION_DAYS" -delete 2>/dev/null || true

BACKUP_COUNT="$(ls -1 "$BACKUP_DIR"/tradepilot-data-*.tar.gz 2>/dev/null | wc -l | tr -d ' ')"
ISO_NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Atomically publish backup metadata for /api/health visibility
META_TMP="${DATA_DIR}/_meta/.last-backup.json.tmp"
cat > "$META_TMP" <<EOF
{
  "lastBackupAt": "${ISO_NOW}",
  "archiveName": "${ARCHIVE_NAME}",
  "sizeBytes": ${SIZE_BYTES},
  "sha256": "${SHA256}",
  "retentionDays": ${RETENTION_DAYS},
  "backupCount": ${BACKUP_COUNT},
  "verified": true
}
EOF
mv "$META_TMP" "${DATA_DIR}/_meta/last-backup.json"

echo "[backup] Created verified archive ${ARCHIVE_NAME} (${SIZE_BYTES} bytes, sha256=${SHA256}, count=${BACKUP_COUNT})"
