#!/usr/bin/env bash
# End-to-end run against a real GitLab CE, set up by test/gitlab/setup.sh.
#
#   tests/e2e.sh        returns the client status; failed cleanup also fails a
#                       successful run.
#   tests/e2e.sh up     starts GitLab and sets it up, and leaves it standing
#   tests/e2e.sh down   removes that stack with its volumes
#
# GitLab needs minutes to start, the servers seconds. A run therefore reuses the
# GitLab that `up` has set up for this checkout and leaves it standing; only the
# servers and the test client are built again and started fresh, so a double
# check that switches a line in the server measures the new image against the
# same GitLab. A run that finds no GitLab starts a stack of its own, under a
# name with its process id, and removes it at the end, whatever the result.
#
# Every stack belongs to the checkout: its project name and its server image
# carry the hash of the path of the checkout, and each of its containers carries
# that hash as owner label. Another checkout, or another run, has other names,
# and a stack with a container of another owner is neither reused nor removed.
set -uo pipefail
cd "$(dirname "$0")/../test"

ROOT="$(cd .. && pwd)"
export E2E_OWNER="$(printf '%s' "${ROOT}" | sha256sum | cut -c1-8)"
WARM="mcp-gitlab-e2e-${E2E_OWNER}"
COMPOSE=(docker compose --env-file e2e.env)
SERVERS=(mcp-gitlab mcp-gitlab-legacy mcp-gitlab-no-token mcp-gitlab-auth)

# the stack the following commands act on
_use() {
    STACK="$1"
    export COMPOSE_PROJECT_NAME="${STACK}" E2E_SERVER_IMAGE="mcp-gitlab-e2e-server:${STACK}"
}
# every container of the stack carries this checkout as owner label; a
# container without the label is no proof, and a listing that fails keeps the stack
_owned() {
    local listing id owner
    if ! listing=$(docker ps -a --filter "label=com.docker.compose.project=${STACK}" --format '{{.ID}} {{.Label "mcp-gitlab.e2e-owner"}}'); then
        echo "the containers of the stack ${STACK} could not be listed, so the stack stays" >&2
        return 1
    fi
    while read -r id owner; do
        [[ -z "${id}" ]] && continue
        [[ "${owner}" == "${E2E_OWNER}" ]] || return 1
    done <<< "${listing}"
    local kind filter name
    for kind in volume network; do
        for filter in "label=com.docker.compose.project=${STACK}" "name=${STACK}_"; do
            if ! listing=$(docker "${kind}" ls --filter "${filter}" --format '{{.Name}} {{.Label "mcp-gitlab.e2e-owner"}}'); then
                echo "the ${kind}s of the stack ${STACK} could not be listed, so the stack stays" >&2
                return 1
            fi
            while read -r name owner; do
                [[ -z "${name}" ]] && continue
                # the name filter matches inside a name; only the prefix belongs to this project
                [[ "${filter}" == name=* && "${name}" != "${STACK}_"* ]] && continue
                if [[ "${owner}" != "${E2E_OWNER}" ]]; then
                    echo "the stack ${STACK} holds the ${kind} ${name} of another owner, or of none, and stays" >&2
                    return 1
                fi
            done <<< "${listing}"
        done
    done
}
_down() {
    if ! _owned; then
        echo "the stack ${STACK} holds a container of another owner, or of none, and stays"
        return 1
    fi
    if ! "${COMPOSE[@]}" down -v --remove-orphans; then
        echo "the stack ${STACK} could not be removed"
        return 1
    fi
    docker image rm "${E2E_SERVER_IMAGE}" "${STACK}-test-client" > /dev/null 2>&1 || true
}
_ready() { _owned && "${COMPOSE[@]}" exec -T gitlab test -f /var/opt/gitlab/mcp-gitlab-setup-done > /dev/null 2>&1; }
_up() {
    _down || return 1
    "${COMPOSE[@]}" up -d gitlab \
        && "${COMPOSE[@]}" cp gitlab/setup.rb gitlab:/assets/mcp-gitlab-setup.rb \
        && "${COMPOSE[@]}" cp gitlab/setup.sh gitlab:/assets/mcp-gitlab-setup.sh \
        && { "${COMPOSE[@]}" exec -T gitlab bash /assets/mcp-gitlab-setup.sh || _ready; }
    # the docker daemon can lose the exec session while the machine queue holds
    # the run still, after setup.sh has finished; its marker says it did
}

_use "${WARM}"
case "${1:-run}" in
    up | down | run) ;;
    *)
        echo "usage: tests/e2e.sh [up|down]" >&2
        exit 2
        ;;
esac

# one command of this checkout at a time, before any stack changes: the servers of the reused stack have fixed names
LOCK_FILE="${E2E_LOCK_FILE:-../build/e2e.lock}"
mkdir -p "$(dirname "${LOCK_FILE}")"
exec 9> "${LOCK_FILE}"
if ! flock -n 9; then
    echo "FAIL  another command of the end-to-end suite of this checkout runs"
    exit 1
fi

case "${1:-run}" in
    up)
        if _ready; then
            echo "the GitLab of the test stack is set up already"
            exit 0
        fi
        _up || { echo "FAIL  the GitLab of the test stack could not be set up"; exit 1; }
        exit 0
        ;;
    down)
        _down
        exit $?
        ;;
    run) ;;
esac

COLD=""
# the stack of this run alone is removed at the end; a removal that fails
# turns a green run red, and a red run keeps its own status
_remove_cold() {
    local status="$1"
    [[ -n "${COLD}" ]] || return 0
    _use "${COLD}"
    if ! _down && [[ ${status} -eq 0 ]]; then
        echo "FAIL  the stack ${COLD} could not be removed after the run"
        exit 1
    fi
}
trap '_remove_cold $?' EXIT
RESULT=1
if _ready; then
    echo "reusing the GitLab of the test stack"
else
    # a stack of this run alone; the trap removes it
    COLD="${WARM}-run$$"
    _use "${COLD}"
    if ! _up; then
        echo "FAIL  the GitLab of the test stack could not be set up"
        exit 1
    fi
fi
if "${COMPOSE[@]}" build \
    && "${COMPOSE[@]}" up -d --wait --force-recreate --no-deps "${SERVERS[@]}"; then
    "${COMPOSE[@]}" run --rm --no-deps test-client
    RESULT=$?
else
    echo "FAIL  the servers of the test stack could not be built or started"
fi
if [[ ${RESULT} -ne 0 ]]; then
    "${COMPOSE[@]}" logs --no-color --tail 200
fi
# the reused GitLab stays; only the servers of this run go, and a removal that
# fails turns a green run red
if [[ -z "${COLD}" ]] && ! { _owned && "${COMPOSE[@]}" rm -f -s "${SERVERS[@]}" > /dev/null; }; then
    echo "FAIL  the servers of the stack ${STACK} could not be removed after the run"
    [[ ${RESULT} -eq 0 ]] && RESULT=1
fi
exit "${RESULT}"
