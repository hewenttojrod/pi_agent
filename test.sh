#!/usr/bin/env bash
# pi_agent unified test runner
# Usage: bash modules/pi_agent/test.sh [client|bridge|django|all]
#   client  — typecheck + client unit tests + export verification
#   bridge  — bridge acceptance tests (spawns native bridge on :8091)
#   django  — Django autopilot service tests
#   all     — all of the above (default)
#
# Exit 0 = all pass, 1 = at least one failure.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TSC="$REPO_ROOT/client/node_modules/.bin/tsc"
CLIENT_DIR="$SCRIPT_DIR/client"
BRIDGE_DIR="$SCRIPT_DIR/bridge"

TARGET="${1:-all}"
FAILED=0

# ── Client: typecheck ──────────────────────────────────────────────────────
run_client_typecheck() {
  echo "═══ [client] tsc typecheck ═══"
  if "$TSC" -b "$REPO_ROOT/client/tsconfig.json" 2>&1; then
    echo "  PASS: tsc clean"
  else
    echo "  FAIL: tsc errors"
    return 1
  fi
}

# ── Client: unit tests ─────────────────────────────────────────────────────
run_client_tests() {
  echo "═══ [client] unit tests ═══"
  local f
  for f in "$CLIENT_DIR"/test/*.test.mjs; do
    [ -f "$f" ] || continue
    local name
    name=$(basename "$f")
    if node --experimental-strip-types --test "$f" 2>&1 | tail -5; then
      echo "  PASS: $name"
    else
      echo "  FAIL: $name"
      return 1
    fi
  done
}

# ── Client: combined ───────────────────────────────────────────────────────
run_client() {
  local rc=0
  run_client_typecheck || rc=1
  run_client_tests || rc=1
  return $rc
}

# ── Bridge: acceptance tests ───────────────────────────────────────────────
run_bridge() {
  echo "═══ [bridge] acceptance tests ═══"
  if node "$BRIDGE_DIR/test/bridge_test.mjs" 2>&1 | tail -10; then
    echo "  PASS: bridge_test"
  else
    echo "  FAIL: bridge_test"
    return 1
  fi
  if node "$BRIDGE_DIR/test/p5_test.mjs" 2>&1 | tail -10; then
    echo "  PASS: p5_test"
  else
    echo "  FAIL: p5_test"
    return 1
  fi
}

# ── Django: service tests ──────────────────────────────────────────────────
run_django() {
  echo "═══ [django] autopilot service tests ═══"
  cd "$REPO_ROOT"
  if python3 -m pytest modules/pi_agent/server/autopilot_test.py -v 2>&1 | tail -15; then
    echo "  PASS: autopilot_test"
  else
    # Try Django test runner as fallback
    if python3 manage.py test modules.pi_agent --verbosity=2 2>&1 | tail -15; then
      echo "  PASS: django test runner"
    else
      echo "  FAIL: django tests"
      return 1
    fi
  fi
}

# ── Dispatch ───────────────────────────────────────────────────────────────
case "$TARGET" in
  client)
    run_client || FAILED=1
    ;;
  bridge)
    run_bridge || FAILED=1
    ;;
  django)
    run_django || FAILED=1
    ;;
  all)
    run_client || FAILED=1
    run_bridge || FAILED=1
    run_django || FAILED=1
    ;;
  *)
    echo "Usage: $0 [client|bridge|django|all]"
    exit 1
    ;;
esac

echo ""
if [ "$FAILED" -eq 0 ]; then
  echo "═══ ALL TESTS PASSED ═══"
else
  echo "═══ SOME TESTS FAILED ═══"
fi
exit $FAILED
