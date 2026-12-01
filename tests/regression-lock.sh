#!/usr/bin/env bash
# Lock contract of tests/regression.mjs, with the real command line: a second
# invocation is refused while the first one runs, also after the stale time of
# the lock has passed (the group runs as an asynchronous child, so the lock keeps
# being touched), the lock goes with the run, and the lock of a dead process is
# taken over.
#
# Usage: tests/regression-lock.sh

set -uo pipefail
REGRESSION="$(cd "$(dirname "$0")" && pwd)/regression.mjs"

PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT
cd "${WORK}" || exit 1
# the group `docs` runs 6s, every other group ends at once; the lock counts a run
# as dead after 2s without a touch and is touched every 0.5s
cat > package.json << 'JSON'
{
  "name": "lock-contract",
  "version": "0.0.0",
  "scripts": {
    "test:docs": "node -e \"setTimeout(() => {}, 6000)\"",
    "test:compose": "node -e 0",
    "test:unit": "node -e 0",
    "test:lock": "node -e 0",
    "test:audit": "node -e 0",
    "test:image": "node -e 0",
    "test:e2e": "node -e 0"
  }
}
JSON
export REGRESSION_JOURNAL="${WORK}/journal.json"
export REGRESSION_LOCK_STALE_MS=2000
export REGRESSION_LOCK_BEAT_MS=500
LOCK="${REGRESSION_JOURNAL}.lock"

echo "==> Lock contract: tests/regression.mjs"

node "${REGRESSION}" --from docs --to docs > first.log 2>&1 &
FIRST=$!
# the first run holds its lock after 1s; the second asks after 4s, twice the stale time
sleep 4
node "${REGRESSION}" --from docs --to docs > second.log 2>&1
SECOND=$?
if [[ ${SECOND} -eq 2 && "$(cat second.log)" == *"another regression of this project runs"* ]]; then
    _pass "second_invocation_refused_while_the_first_runs"
else
    _fail "second_invocation_refused_while_the_first_runs" "exit ${SECOND}: $(cat second.log)"
fi
wait "${FIRST}"
FIRST_EXIT=$?
if [[ ${FIRST_EXIT} -eq 0 ]]; then
    _pass "first_invocation_finishes_with_its_lock"
else
    _fail "first_invocation_finishes_with_its_lock" "exit ${FIRST_EXIT}: $(cat first.log)"
fi
if [[ ! -e "${LOCK}" ]]; then
    _pass "lock_removed_with_the_run"
else
    _fail "lock_removed_with_the_run" "${LOCK} remains"
fi

# the lock of a process that no longer exists
node -e 0 &
DEAD=$!
wait "${DEAD}"
printf '%s' "${DEAD}" > "${LOCK}"
if node "${REGRESSION}" --from compose --to compose > third.log 2>&1; then
    _pass "lock_of_a_dead_process_taken_over"
else
    _fail "lock_of_a_dead_process_taken_over" "$(cat third.log)"
fi

echo ""
echo "==> Lock contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
