#!/usr/bin/env bash
# End-to-end run against a real GitLab CE, set up by test/gitlab/setup.sh.
#
#   tests/e2e.sh        the run: the test client's exit code is the result, the
#                       logs of every container are printed on a failure
#   tests/e2e.sh up     starts GitLab and sets it up, and leaves it standing
#   tests/e2e.sh down   removes the stack with its volumes
#
# GitLab needs minutes to start, the servers seconds. A run therefore reuses a
# GitLab that `up` has set up and leaves it standing; only the servers and the
# test client are built again and started fresh, so a double check that
# switches a line in the server measures the new image against the same GitLab.
# A run that finds no GitLab starts its own and removes the stack at the end,
# whatever the result.
set -uo pipefail
cd "$(dirname "$0")/../test"

COMPOSE=(docker compose --env-file e2e.env)
SERVERS=(mcp-gitlab mcp-gitlab-legacy mcp-gitlab-no-token mcp-gitlab-auth)
_down() { "${COMPOSE[@]}" down -v --remove-orphans; }
_ready() { "${COMPOSE[@]}" exec -T gitlab test -f /var/opt/gitlab/mcp-gitlab-setup-done > /dev/null 2>&1; }
_up() {
    _down
    "${COMPOSE[@]}" up -d gitlab \
        && "${COMPOSE[@]}" cp gitlab/setup.rb gitlab:/assets/mcp-gitlab-setup.rb \
        && "${COMPOSE[@]}" cp gitlab/setup.sh gitlab:/assets/mcp-gitlab-setup.sh \
        && { "${COMPOSE[@]}" exec -T gitlab bash /assets/mcp-gitlab-setup.sh || _ready; }
    # the docker daemon can lose the exec session while the machine queue holds
    # the run still, after setup.sh has finished; its marker says it did
}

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
    *)
        echo "usage: tests/e2e.sh [up|down]" >&2
        exit 2
        ;;
esac

OWN=0
RESULT=1
if _ready; then
    echo "reusing the GitLab of the test stack"
elif _up; then
    OWN=1
else
    echo "FAIL  the GitLab of the test stack could not be set up"
    _down
    exit 1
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
if [[ ${OWN} -eq 1 ]]; then
    _down
else
    "${COMPOSE[@]}" rm -f -s "${SERVERS[@]}" > /dev/null
fi
exit "${RESULT}"
