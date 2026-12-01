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
if [[ "$1" == compose && " $* " == *" down "* ]]; then
    echo down >> "${FAKE_DOCKER_LOG}.downs"
    [[ "${FAKE_DOWN:-}" == fail ]] && exit 1
    [[ "${FAKE_DOWN:-}" == fail-after-first && $(wc -l < "${FAKE_DOCKER_LOG}.downs") -gt 1 ]] && exit 1
fi
if [[ "$1" == compose && " $* " == *" run "* && "$*" == *test-client* && "${FAKE_CLIENT:-}" == fail ]]; then
    exit 7
fi
if [[ "$1" == compose && " $* " == *" rm "* && "${FAKE_RM:-}" == fail ]]; then
    exit 1
fi
# the marker of a set-up GitLab is missing
if [[ "$1" == compose && " $* " == *" exec "* && " $* " == *" test -f "* && "${FAKE_READY:-}" == no ]]; then
    exit 1
fi
if [[ "$1" == build && "${FAKE_BUILD:-}" == fail ]]; then
    exit 1
fi
if [[ "$1" == image && "$2" == rm && "${FAKE_IMAGE_RM:-}" == fail ]]; then
    exit 1
fi
case "$1" in
    create)
        case "${FAKE_CREATE:-}" in
            conflict) echo 'Error response from daemon: Conflict. The container name is already in use' >&2; exit 1 ;;
            noid) echo created; exit 0 ;;
        esac
        echo c0ffee0000000000000000000000000000000000000000000000000000000001; exit 0 ;;
    run)
        [[ -n "${FAKE_RUN_STATUS:-}" ]] && exit "${FAKE_RUN_STATUS}"
        [[ "${FAKE_RUN:-}" == conflict ]] && { echo 'Error response from daemon: Conflict. The container name is already in use' >&2; exit 125; }
        [[ "${FAKE_RUN:-}" == fail-silent ]] && exit 1
        [[ " $* " == *" -d "* ]] && echo c0ffee0000000000000000000000000000000000000000000000000000000001
        exit 0 ;;
    rm) [[ "${FAKE_CONTAINER_RM:-}" == fail ]] && exit 1; exit 0 ;;
    rmi) [[ "${FAKE_RMI:-}" == fail ]] && exit 1; exit 0 ;;
    wait) echo 1; exit 0 ;;
    logs) echo "${FAKE_LOGS:-}"; exit 0 ;;
    inspect) echo healthy; exit 0 ;;
esac
if [[ "$1" == ps ]]; then
    case "${FAKE_PS}" in
        fail) exit 1 ;;
        own) echo "c0ffee000001 ${FAKE_OWNER}" ;;
        foreign) echo "c0ffee000001 ffffffff" ;;
        unlabelled) echo "c0ffee000001 " ;;
        own_then_unlabelled) printf 'c0ffee000001 %s\nc0ffee000002 \n' "${FAKE_OWNER}" ;;
    esac
fi
exit 0
FAKE
chmod +x "${WORK}/bin/docker"
export PATH="${WORK}/bin:${PATH}"
export FAKE_DOCKER_LOG="${WORK}/docker.log"
export FAKE_OWNER="${OWNER}"
export IMAGE_CHECK_LOCK_FILE="${WORK}/image-check.lock"
PRODUCT="mwaeckerlin/mcp-gitlab"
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

for listing in unlabelled own_then_unlabelled; do
    _run "${listing}" down
    if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && "${OUTPUT}" == *"another owner, or of none"* ]]; then
        _pass "${listing}_container_keeps_the_stack"
    else
        _fail "${listing}_container_keeps_the_stack" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
    fi
done

_run own down
if [[ ${STATUS} -eq 0 && ${CHANGED} -eq 1 ]]; then
    _pass "own_containers_are_removed"
else
    _fail "own_containers_are_removed" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT}"
fi

# a down that fails ends the command, and nothing is started after it
for command in down up run; do
    : > "${FAKE_DOCKER_LOG}"
    OUTPUT=$(FAKE_PS=own FAKE_DOWN=fail FAKE_READY=no bash "${ROOT}/tests/e2e.sh" "${command}" 2>&1)
    STATUS=$?
    if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"could not be removed"* ]] && ! grep -q -E '^(compose .* (up|cp)|image rm)' "${FAKE_DOCKER_LOG}"; then
        _pass "failed_down_ends_${command}_without_a_start"
    else
        _fail "failed_down_ends_${command}_without_a_start" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
    fi
done

# the final cleanup of a whole run: a removal that fails turns a green run red,
# and a red run keeps its own status. Cold: no GitLab is set up, the run starts
# a stack of its own, and the EXIT trap removes it. Warm: the GitLab of the
# checkout is reused and stays, and only the servers of the run are removed.
_final() {
    : > "${FAKE_DOCKER_LOG}"
    rm -f "${FAKE_DOCKER_LOG}.downs"
    OUTPUT=$(FAKE_PS=own FAKE_READY="$1" FAKE_DOWN="$2" FAKE_RM="$3" FAKE_CLIENT="$4" bash "${ROOT}/tests/e2e.sh" run 2>&1)
    STATUS=$?
}
_final no fail-after-first ok pass
if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"could not be removed after the run"* ]]; then
    _pass "cold_failed_removal_turns_a_green_run_red"
else
    _fail "cold_failed_removal_turns_a_green_run_red" "exit ${STATUS}: ${OUTPUT}"
fi
_final no fail-after-first ok fail
if [[ ${STATUS} -eq 7 ]]; then
    _pass "cold_red_run_keeps_its_status_after_a_failed_removal"
else
    _fail "cold_red_run_keeps_its_status_after_a_failed_removal" "exit ${STATUS}: ${OUTPUT}"
fi
_final yes ok fail pass
if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"could not be removed after the run"* ]] && ! grep -q -E '^compose .* down' "${FAKE_DOCKER_LOG}"; then
    _pass "warm_failed_server_removal_turns_a_green_run_red_and_keeps_gitlab"
else
    _fail "warm_failed_server_removal_turns_a_green_run_red_and_keeps_gitlab" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
_final yes ok fail fail
if [[ ${STATUS} -eq 7 ]]; then
    _pass "warm_red_run_keeps_its_status_after_a_failed_server_removal"
else
    _fail "warm_red_run_keeps_its_status_after_a_failed_server_removal" "exit ${STATUS}: ${OUTPUT}"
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

# the image contract runs against a build of this checkout under its own tag,
# which is removed afterwards; a removal that fails turns a passed check red, a
# failed build runs no check, and a held lock builds nothing
_image() {
    : > "${FAKE_DOCKER_LOG}"
    rm -f "${WORK}/checked"
    printf '#!/usr/bin/env bash\necho "checked $1" > "%s/checked"\nexit %s\n' "${WORK}" "$1" > "${WORK}/check.sh"
    OUTPUT=$(FAKE_BUILD="$2" FAKE_IMAGE_RM="$3" bash "${ROOT}/tests/with-image.sh" "${PRODUCT}" "${WORK}/check.sh" 2>&1)
    STATUS=$?
}
_image 0 "" ""
if [[ ${STATUS} -eq 0 ]] && grep -q -E "^build --tag ${PRODUCT}:check-${OWNER} \.( |$)" "${FAKE_DOCKER_LOG}" \
    && [[ "$(cat "${WORK}/checked" 2>/dev/null)" == "checked ${PRODUCT}:check-${OWNER}" ]] \
    && grep -q -E "^image rm ${PRODUCT}:check-${OWNER}( |$)" "${FAKE_DOCKER_LOG}" && [[ $(grep -c "^image rm" "${FAKE_DOCKER_LOG}") -eq 1 ]]; then
    _pass "image_check_runs_against_a_private_build_that_is_removed_afterwards"
else
    _fail "image_check_runs_against_a_private_build_that_is_removed_afterwards" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
_image 0 fail ""
if [[ ${STATUS} -ne 0 && ! -e "${WORK}/checked" ]]; then
    _pass "failed_image_build_runs_no_check"
else
    _fail "failed_image_build_runs_no_check" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
_image 0 "" fail
if [[ ${STATUS} -eq 1 && "${OUTPUT}" == *"could not be removed"* ]]; then
    _pass "failed_image_removal_turns_a_passed_check_red"
else
    _fail "failed_image_removal_turns_a_passed_check_red" "exit ${STATUS}: ${OUTPUT}"
fi
_image 3 "" fail
if [[ ${STATUS} -eq 3 ]]; then
    _pass "failed_check_keeps_its_status_after_a_failed_image_removal"
else
    _fail "failed_check_keeps_its_status_after_a_failed_image_removal" "exit ${STATUS}: ${OUTPUT}"
fi
exec 8> "${IMAGE_CHECK_LOCK_FILE}"
flock -n 8
_image 0 "" ""
if [[ ${STATUS} -ne 0 && ! -s "${FAKE_DOCKER_LOG}" && ! -e "${WORK}/checked" && "${OUTPUT}" == *"another image check"* ]]; then
    _pass "image_check_builds_nothing_while_the_lock_is_held"
else
    _fail "image_check_builds_nothing_while_the_lock_is_held" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
exec 8>&-

# the image contract uses and removes only the containers it created, by the id
# that create or run printed; the real functions of tests/image-contract.sh run
# against the fake docker
CONTAINER=c0ffee0000000000000000000000000000000000000000000000000000000001
_contract() {
    : > "${FAKE_DOCKER_LOG}"
    OUTPUT=$(bash -c 'source "$1/tests/image-contract.sh"; shift; "$@"; echo "RESULT ${PASS} ${FAIL} ${FAILED_NAMES[*]:-}"' _ "${ROOT}" "$@" 2>&1)
}
_result() { [[ "${OUTPUT}" == *"RESULT $1"* ]]; }
_called() { grep -q -E "^$1( |$)" "${FAKE_DOCKER_LOG}"; }
_no_container_call() { ! grep -q -E '^(rm|start|wait|logs|inspect|cp) ' "${FAKE_DOCKER_LOG}"; }
_check() {
    local name="$1"
    shift
    if "$@"; then
        _pass "${name}"
    else
        _fail "${name}" "$(tail -c 400 <<< "${OUTPUT}"); $(cat "${FAKE_DOCKER_LOG}")"
    fi
}
_check_all() { local test; for test in "$@"; do eval "${test}" || return 1; done; }

FAKE_CREATE=conflict _contract _start_refused img refusal refused
_check contract_create_conflict_fails_the_case_and_removes_nothing _check_all '_result "0 1 img_refusal"' _no_container_call
FAKE_CREATE=noid _contract _start_refused img refusal refused
_check contract_create_without_an_id_fails_the_case_and_removes_nothing _check_all '_result "0 1 img_refusal"' _no_container_call
FAKE_RUN=conflict _contract _healthy img health
_check contract_run_conflict_fails_the_case_and_removes_nothing _check_all '_result "0 1 img_health"' _no_container_call
FAKE_LOGS=refused TOKEN_FILE_CONTENT=token _contract _start_refused img refusal refused
_check contract_refusal_uses_and_removes_its_container_by_id _check_all '_result "1 0"' '_called "cp [^ ]+ ${CONTAINER}:/app/token"' \
    '_called "start ${CONTAINER}"' '_called "wait ${CONTAINER}"' '_called "logs ${CONTAINER}"' '_called "rm -f ${CONTAINER}"'
_contract _healthy img health
_check contract_health_case_inspects_and_removes_its_container_by_id _check_all '_result "1 0"' '_called "inspect .*${CONTAINER}"' '_called "rm -f ${CONTAINER}"'
FAKE_CONTAINER_RM=fail FAKE_LOGS=refused _contract _start_refused img refusal refused
_check contract_failed_removal_fails_beside_a_passed_refusal _result "1 1 img_refusal_container_removed"
FAKE_CONTAINER_RM=fail FAKE_LOGS=other _contract _start_refused img refusal refused
_check contract_failed_removal_keeps_a_red_case_red _result "0 2 img_refusal_container_removed img_refusal"
FAKE_CONTAINER_RM=fail _contract _healthy img health
_check contract_failed_removal_fails_beside_a_passed_health_case _result "1 1 img_health_container_removed"
_contract _build_context_without_tests
_check contract_build_context_passes_on_a_clean_stage _check_all '_result "1 0"' '_called "rmi -f mcp-gitlab-build-context:[0-9]+"'
FAKE_RUN=fail-silent _contract _build_context_without_tests
_check contract_build_context_run_failure_fails_the_case _check_all '_result "0 1 build_context_without_tests"' '_called "rmi -f mcp-gitlab-build-context:[0-9]+"'
FAKE_RMI=fail _contract _build_context_without_tests
_check contract_build_context_removal_failure_fails_the_contract _result "1 1 build_context_image_removed"
FAKE_RUN_STATUS=127 _contract _no_interpreter img /bin/sh sh -c :
_check contract_interpreter_absent_on_status_127 _result "1 0"
for status in 126 125; do
    FAKE_RUN_STATUS=${status} _contract _no_interpreter img /bin/sh sh -c :
    _check contract_status_${status}_shows_no_absence _check_all '_result "0 1 img_no_sh"' "[[ \"\${OUTPUT}\" == *\"status ${status}\"* ]]"
done
FAKE_RUN_STATUS=0 _contract _no_interpreter img /bin/sh sh -c :
_check contract_interpreter_that_runs_fails _check_all '_result "0 1 img_no_sh"' '[[ "${OUTPUT}" == *"not headless"* ]]'

echo ""
echo "==> Ownership contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
