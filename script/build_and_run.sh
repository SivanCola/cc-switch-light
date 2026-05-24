#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-run}"
APP_NAME="cc-switch-light"
PORT="1420"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

stop_existing() {
  pkill -f "target/debug/${APP_NAME}" >/dev/null 2>&1 || true
  pkill -f "node .*tauri dev" >/dev/null 2>&1 || true
  pkill -f "node .*vite" >/dev/null 2>&1 || true

  local pids
  pids="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    kill $pids >/dev/null 2>&1 || true
  fi
}

run_dev() {
  npm run dev
}

stop_existing

case "$MODE" in
  run)
    run_dev
    ;;
  --debug|debug)
    npm run dev:renderer &
    VITE_PID=$!
    trap 'kill "$VITE_PID" >/dev/null 2>&1 || true' EXIT
    cargo run --manifest-path src-tauri/Cargo.toml --no-default-features
    ;;
  --logs|logs|--telemetry|telemetry)
    run_dev
    ;;
  --verify|verify)
    npm run dev >/tmp/cc-switch-light-dev.log 2>&1 &
    DEV_PID=$!
    trap 'kill "$DEV_PID" >/dev/null 2>&1 || true; stop_existing' EXIT
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if pgrep -f "target/debug/${APP_NAME}" >/dev/null 2>&1; then
        echo "${APP_NAME} launched"
        exit 0
      fi
      sleep 1
    done
    echo "${APP_NAME} did not launch in time" >&2
    tail -n 80 /tmp/cc-switch-light-dev.log >&2 || true
    exit 1
    ;;
  --build|build)
    npm run build
    ;;
  *)
    echo "usage: $0 [run|--debug|--logs|--telemetry|--verify|--build]" >&2
    exit 2
    ;;
esac
