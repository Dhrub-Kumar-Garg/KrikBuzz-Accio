#!/bin/sh
set -eu

DISK_MAX_PCT="${DISK_MAX_PCT:-80}"
MEM_MAX_PCT="${MEM_MAX_PCT:-85}"
STATUS=0

echo "=== Host Disk Usage ==="
df -h /
ROOT_USED="$(df -P / | awk 'NR==2 { gsub("%","",$5); print $5 }')"
echo "Root disk used: ${ROOT_USED}% (threshold ${DISK_MAX_PCT}%)"
if [ "${ROOT_USED}" -ge "${DISK_MAX_PCT}" ]; then
  echo "ALERT: root disk usage ${ROOT_USED}% >= ${DISK_MAX_PCT}%" >&2
  STATUS=1
fi

echo ""
echo "=== Host Memory Usage ==="
free -m
MEM_USED="$(free -m | awk 'NR==2 { printf "%d", ($3/$2)*100 }')"
echo "Memory used: ${MEM_USED}% (threshold ${MEM_MAX_PCT}%)"
if [ "${MEM_USED}" -ge "${MEM_MAX_PCT}" ]; then
  echo "ALERT: memory usage ${MEM_USED}% >= ${MEM_MAX_PCT}%" >&2
  STATUS=1
fi

if command -v docker >/dev/null 2>&1; then
  echo ""
  echo "=== Docker Disk Usage ==="
  docker system df

  echo ""
  echo "=== Container Stats (snapshot) ==="
  docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}'

  echo ""
  echo "=== Container Restart Counts ==="
  docker inspect --format '{{.Name}} restarts={{.RestartCount}} status={{.State.Status}}' \
    krikbuzz-postgres krikbuzz-redis krikbuzz-api-1 krikbuzz-api-2 krikbuzz-web krikbuzz-nginx 2>/dev/null || true
fi

exit "${STATUS}"
