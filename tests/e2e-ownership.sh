#!/usr/bin/env bash
# Ownership contract of tests/e2e.sh with a fake `docker` first in PATH: a stack
# is changed only when its containers were listed and carry this checkout's owner
# label, and only while the checkout's lock is held. The fake docker records its
# calls; no stack is started.
#
# Usage: tests/e2e-ownership.sh

set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OWNER="$(printf '%s' "${ROOT}" | sha256sum | cut -c1-8)"

PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT
mkdir "${WORK}/bin"
cat > "${WORK}/bin/docker" << 'FAKE'
#!/usr/bin/env bash
echo "$*" >> "${FAKE_DOCKER_LOG}"
if [[ "$1" == ps ]]; then
    case "${FAKE_PS}" in
        fail) exit 1 ;;
        own) echo "${FAKE_OWNER}" ;;
        foreign) echo "ffffffff" ;;
    esac
fi
exit 0
FAKE
chmod +x "${WORK}/bin/docker"
export PATH="${WORK}/bin:${PATH}"
export FAKE_DOCKER_LOG="${WORK}/docker.log"
export FAKE_OWNER="${OWNER}"
export E2E_LOCK_FILE="${WORK}/e2e.lock"

# runs `tests/e2e.sh <command>` with the fake listing; sets STATUS and OUTPUT, and
# CHANGED=1 when the fake docker saw a command that changes a stack
_run() {
    : > "${FAKE_DOCKER_LOG}"
    OUTPUT=$(FAKE_PS="$1" bash "${ROOT}/tests/e2e.sh" "$2" 2>&1)
    STATUS=$?
    CHANGED=0
    grep -q -E '^(compose .* (down|up|cp|exec)|image rm)' "${FAKE_DOCKER_LOG}" && CHANGED=1
}

echo "==> Ownership contract: tests/e2e.sh"

_run fail down
if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"could not be listed"* ]]; then
    _pass "failed_listing_keeps_the_stack_on_down"
else
    _fail "failed_listing_keeps_the_stack_on_down" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi

_run fail up
if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"could not be listed"* ]]; then
    _pass "failed_listing_keeps_the_stack_on_up"
else
    _fail "failed_listing_keeps_the_stack_on_up" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi

_run foreign down
if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"container of another owner"* ]]; then
    _pass "container_of_another_owner_keeps_the_stack"
else
    _fail "container_of_another_owner_keeps_the_stack" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi

_run own down
if [[ ${STATUS} -eq 0 && ${CHANGED} -eq 1 ]]; then
    _pass "own_containers_are_removed"
else
    _fail "own_containers_are_removed" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi

# the lock of the checkout is held: no command touches a stack
exec 8> "${E2E_LOCK_FILE}"
flock -n 8
_run own down
if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"another command of the end-to-end suite"* ]]; then
    _pass "down_changes_nothing_while_the_lock_is_held"
else
    _fail "down_changes_nothing_while_the_lock_is_held" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi
_run own up
if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"another command of the end-to-end suite"* ]]; then
    _pass "up_changes_nothing_while_the_lock_is_held"
else
    _fail "up_changes_nothing_while_the_lock_is_held" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi
exec 8>&-

echo ""
echo "==> Ownership contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
