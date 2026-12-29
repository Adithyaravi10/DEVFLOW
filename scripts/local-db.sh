#!/usr/bin/env bash
# DevFlow local PostgreSQL helper (Windows + Git Bash, no admin rights needed).
# Uses the PostgreSQL 19 binaries from .devdb/node_modules/@embedded-postgres.
# Usage: scripts/local-db.sh start|stop|status|logs
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$ROOT/.devdb/node_modules/@embedded-postgres/windows-x64/native/bin"
DATA_WIN="$(cd "$ROOT/.devdb" && pwd -W)/data"
LOG_WIN="$(cd "$ROOT/.devdb" && pwd -W)/postgres.log"

case "${1:-status}" in
  start)
    ("$BIN/pg_ctl.exe" -D "$DATA_WIN" -l "$LOG_WIN" -o "-p 5432" start > /dev/null 2>&1 < /dev/null &)
    sleep 3
    tail -n 3 "$ROOT/.devdb/postgres.log"
    ;;
  stop)
    "$BIN/pg_ctl.exe" -D "$DATA_WIN" -m fast stop
    ;;
  status)
    "$BIN/pg_ctl.exe" -D "$DATA_WIN" status
    ;;
  logs)
    tail -n 30 "$ROOT/.devdb/postgres.log"
    ;;
  *)
    echo "Usage: scripts/local-db.sh start|stop|status|logs"
    exit 1
    ;;
esac
