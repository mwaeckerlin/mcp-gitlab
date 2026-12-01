#!/usr/bin/env bash
# End-to-end run against a real GitLab CE, set up by test/gitlab/setup.sh.
#
#   tests/e2e.sh        the run: the test client's exit code is the result, the
#                       logs of every container are printed on a failure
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
# no container of the stack carries another owner label; a listing that fails keeps the stack
_owned() {
    local listing
    if ! listing=$(docker ps -a --filter "label=com.docker.compose.project=${STACK}" --format '{{.Label "mcp-gitlab.e2e-owner"}}'); then
        echo "the containers of the stack ${STACK} could not be listed, so the stack stays" >&2
        return 1
    fi
    [[ -z "${listing}" ]] || ! grep -q -v -x "${E2E_OWNER}" <<< "${listing}"
}
_down() {
    if ! _owned; then
        echo "the stack ${STACK} holds a container of another owner and stays"
        return 1
    fi
    "${COMPOSE[@]}" down -v --remove-orphans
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
trap '[[ -n "${COLD}" ]] && { _use "${COLD}"; _down; }' EXIT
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
if [[ -z "${COLD}" ]]; then
    "${COMPOSE[@]}" rm -f -s "${SERVERS[@]}" > /dev/null
fi
exit "${RESULT}"
