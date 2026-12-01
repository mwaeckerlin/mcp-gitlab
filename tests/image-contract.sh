#!/usr/bin/env bash
# Image contract: the shipped image is headless and turns healthy from its own
# HEALTHCHECK, also without GitLab and without a token.
#
# The check runs the interpreter as the container entrypoint instead of asking
# the image to look at its own filesystem: a headless image has no `ls` either,
# so a missing tool must be detected from outside. `--pull=never` keeps docker
# from silently pulling a stale image from the registry when the local build is
# missing; that would test the wrong artefact.
#
# Usage: tests/image-contract.sh IMAGE...

set -uo pipefail
CONTRACT_ROOT="$(dirname "$(dirname "$(realpath "${BASH_SOURCE[0]}")")")"

PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

# Absence of the interpreter is the pass condition, so the image itself must be
# present — otherwise every check would "pass" on a nonexistent image.
_image_exists() {
    local image="$1"
    if docker image inspect "${image}" > /dev/null 2>&1; then
        return 0
    fi
    _fail "${image}_image_exists" "image not built — run 'npm run build' first"
    return 1
}

_no_interpreter() {
    local image="$1" path="$2" name="$3" status
    shift 3
    docker run --rm --pull=never --entrypoint "${path}" "${image}" "$@" > /dev/null 2>&1
    status=$?
    # docker reports 127 when the program cannot be found; 126 can mean a file
    # that exists but is not executable, and 125 a failure of docker itself, so
    # only 127 shows absence
    case "${status}" in
    0) _fail "${image}_no_${name}" "${path} exists — image is not headless" ;;
    127) _pass "${image}_no_${name}" ;;
    *) _fail "${image}_no_${name}" "docker run ended with status ${status}, so the absence of ${path} was not shown" ;;
    esac
}

# Only a container that this invocation created is used and removed, by the
# 64-hex id that `docker create` or `docker run -d` prints: a container of the
# same name that already exists is none of ours. A create or run that fails, or
# prints no id, fails the case and names nothing for removal.
CONTAINER_ID=""
_created_id() {
    local last="${1##*$'\n'}"
    [[ "${last}" =~ ^[0-9a-f]{64}$ ]] && CONTAINER_ID="${last}" || CONTAINER_ID=""
    [[ -n "${CONTAINER_ID}" ]]
}

# a container that cannot be removed fails the test beside the result of its
# case, which stays as it is: the container would stay behind
_remove_container() {
    local id="$1" test_name="$2" output
    if ! output=$(docker rm -f "${id}" 2>&1); then
        _fail "${test_name}_container_removed" "container ${id} could not be removed: ${output}"
    fi
}

# the container must end on its own with a non-zero status and print the
# expected message; 30s is the bound for a start on a loaded machine, the
# server ends within a second when it refuses (no event marks a start that
# never ends, so the bound is the verdict for that case). The container runs
# detached and `docker wait` carries the bound: an attached `docker run` hands
# the SIGTERM of `timeout` to node, which runs as PID 1 without a handler and
# ignores it, so the check never ended and the container kept running.
# With TOKEN_FILE_CONTENT set, that content goes into the container as
# /app/token with `docker cp` before the start, so the image itself reads a
# token file of a given content without a host mount.
_start_refused() {
    local image="$1" name="$2" expected="$3"
    shift 3
    local container output status waited source
    if ! output=$(docker create --name "mcp-gitlab-refused-$$-${name}" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none "$@" "${image}" 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the container could not be created: ${output}"
        return
    fi
    container="${CONTAINER_ID}"
    if [[ -n "${TOKEN_FILE_CONTENT:-}" ]]; then
        source=$(mktemp)
        printf '%s' "${TOKEN_FILE_CONTENT}" > "${source}"
        chmod 644 "${source}"
        output=$(docker cp "${source}" "${container}:/app/token" 2>&1)
        status=$?
        rm -f "${source}"
        if [[ ${status} -ne 0 ]]; then
            _fail "${image}_${name}" "the token file could not be copied into the container: ${output}"
            _remove_container "${container}" "${image}_${name}"
            return
        fi
    fi
    if ! output=$(docker start "${container}" 2>&1); then
        _fail "${image}_${name}" "the container could not be started: ${output}"
        _remove_container "${container}" "${image}_${name}"
        return
    fi
    status=$(timeout -k 5 30 docker wait "${container}" 2>&1)
    waited=$?
    output=$(docker logs "${container}" 2>&1)
    _remove_container "${container}" "${image}_${name}"
    if [[ ${waited} -eq 124 || ${waited} -eq 137 ]]; then
        _fail "${image}_${name}" "the server started instead of refusing: still running after 30s"
    elif [[ ${waited} -ne 0 ]]; then
        _fail "${image}_${name}" "docker wait failed: ${status}"
    elif [[ "${status}" == "0" ]]; then
        _fail "${image}_${name}" "ended with status 0: ${output}"
    elif [[ "${output}" != *"${expected}"* ]]; then
        _fail "${image}_${name}" "message «${output}» lacks «${expected}»"
    elif [[ "${output}" == *_that_must_not_be_printed* ]]; then
        _fail "${image}_${name}" "the message prints the token"
    else
        _pass "${image}_${name}"
    fi
}

# the container reports its health itself; no event reaches this script, so the
# state is read every second, at most 30 times
_healthy() {
    local image="$1" name="$2"
    shift 2
    local output id state=""
    if ! output=$(docker run -d --name "mcp-gitlab-health-$$-${name}" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none --health-interval=2s "$@" "${image}" 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the container could not be started: ${output}"
        return
    fi
    id="${CONTAINER_ID}"
    for _ in $(seq 1 30); do
        state=$(docker inspect --format '{{.State.Health.Status}}' "${id}" 2>/dev/null)
        [[ "${state}" == "healthy" ]] && break
        sleep 1
    done
    if [[ "${state}" == "healthy" ]]; then
        _pass "${image}_${name}"
    else
        _fail "${image}_${name}" "health «${state}»: $(docker inspect --format '{{range .State.Health.Log}}{{.Output}}{{end}}' "${id}" 2>&1 | tail -n 3)"
    fi
    _remove_container "${id}" "${image}_${name}"
}

# the build of the server takes the sources and no test file: neither the
# settings of the test stack (test/e2e.env, the root password of GitLab in
# test/docker-compose.yml) nor the test scripts reach its build context. The
# build stage holds that context, so it is built on its own and looked into;
# its base image has a shell, the shipped image has none. The run and the
# removal of the build stage are checked by their status.
_build_context_without_tests() {
    local image="mcp-gitlab-build-context:$$" left output
    if ! docker build --quiet --target build --tag "${image}" "${CONTRACT_ROOT}" > /dev/null 2>&1; then
        _fail "build_context_without_tests" "the build stage could not be built"
        return
    fi
    if ! left=$(docker run --rm --pull=never --network none --entrypoint /bin/sh "${image}" -c \
        'test -f /app/src/server.ts || echo "src/server.ts missing"; for path in test tests .env test/e2e.env; do test -e "/app/${path}" && echo "${path}"; done; true' 2>&1); then
        _fail "build_context_without_tests" "the build stage could not be run: $(echo ${left})"
    elif [[ -z "${left}" ]]; then
        _pass "build_context_without_tests"
    else
        _fail "build_context_without_tests" "the build context holds: $(echo ${left})"
    fi
    if ! output=$(docker rmi -f "${image}" 2>&1); then
        _fail "build_context_image_removed" "the image ${image} could not be removed: ${output}"
    fi
}

# sourced by tests/e2e-ownership.sh, which calls the functions above with a fake docker
[[ "${BASH_SOURCE[0]}" != "$0" ]] && return 0

echo "==> Image contract: headless image with its own health check"

for image in "$@"; do
    _image_exists "${image}" || continue
    _no_interpreter "${image}" /bin/sh      sh      -c :
    _no_interpreter "${image}" /bin/bash    bash    -c :
    _no_interpreter "${image}" /bin/busybox busybox ls /
    _no_interpreter "${image}" /usr/bin/perl perl   -e 1
    # the agent instructions ship with the server, identical to SKILL.md here
    SHIPPED=$(docker run --rm --pull=never --entrypoint /usr/bin/node "${image}" \
        -e "process.stdout.write(require('fs').readFileSync('/app/skills/mcp-gitlab/SKILL.md', 'utf8'))" 2>&1)
    if [[ "${SHIPPED}" == "$(cat "$(dirname "$0")/../SKILL.md")" ]]; then
        _pass "${image}_skill_shipped"
    else
        _fail "${image}_skill_shipped" "/app/skills/mcp-gitlab/SKILL.md missing or different from SKILL.md"
    fi
    USER_ID=$(docker image inspect --format '{{.Config.User}}' "${image}")
    if [[ -n "${USER_ID}" && "${USER_ID}" != "0" && "${USER_ID}" != "root" && "${USER_ID}" != "0:0" ]]; then
        _pass "${image}_not_root (${USER_ID})"
    else
        _fail "${image}_not_root" "the image runs as «${USER_ID:-root}»"
    fi
    # the HEALTHCHECK must run without a shell, because the image has none, and
    # report healthy without GITLAB_URL and without a token, on the default
    # address, on another port and on an IPv6 host
    _healthy "${image}" healthy_without_gitlab
    _healthy "${image}" healthy_on_another_port -e MCP_GITLAB_PORT=4100
    _healthy "${image}" healthy_on_an_ipv6_host -e MCP_GITLAB_HOST=::1 -e MCP_GITLAB_PORT=4200
    # the server trims both values and reads a blank one as unset; the check does the same
    _healthy "${image}" healthy_with_a_padded_port_and_host -e "MCP_GITLAB_HOST= ::1 " -e "MCP_GITLAB_PORT= 4300 "
    _healthy "${image}" healthy_with_a_blank_port_and_host -e "MCP_GITLAB_HOST=   " -e "MCP_GITLAB_PORT=   "
    # a setting that cannot serve stops the start with a message that names the
    # variable and, for a file, the path; a token value never appears in it
    _start_refused "${image}" token_file_missing "GITLAB_TOKEN_FILE names /run/secrets/gitlab_token, which cannot be read: it does not exist" \
        -e GITLAB_TOKEN_FILE=/run/secrets/gitlab_token
    _start_refused "${image}" token_file_empty "GITLAB_TOKEN_FILE names /dev/null, which is empty" \
        -e GITLAB_TOKEN_FILE=/dev/null
    _start_refused "${image}" token_file_directory "GITLAB_TOKEN_FILE names /app, which cannot be read: it is a directory" \
        -e GITLAB_TOKEN_FILE=/app
    TOKEN_FILE_CONTENT=$'glpat_value_that_must_not_be_printed\nsecond_line_that_must_not_be_printed\n' \
        _start_refused "${image}" token_file_line_break "GITLAB_TOKEN_FILE names /app/token, which holds a line break inside the token" \
        -e GITLAB_TOKEN_FILE=/app/token
    _start_refused "${image}" auth_token_and_auth_token_file "MCP_AUTH_TOKEN and MCP_AUTH_TOKEN_FILE are both set" \
        -e MCP_AUTH_TOKEN=value_that_must_not_be_printed -e MCP_AUTH_TOKEN_FILE=/dev/null
    _start_refused "${image}" gitlab_url_invalid "GITLAB_URL must be an http or https address" \
        -e GITLAB_URL=gitlab.example.com
    # an address that does not parse, with user information and query data, and
    # one that parses and carries credentials: the message shows neither
    _start_refused "${image}" gitlab_url_malformed_with_userinfo "GITLAB_URL must be an http or https address" \
        -e "GITLAB_URL=http://user:secret_that_must_not_be_printed@[bad/path?key=query_that_must_not_be_printed"
    _start_refused "${image}" gitlab_url_with_credentials "GITLAB_URL must be an http or https address" \
        -e "GITLAB_URL=https://user:secret_that_must_not_be_printed@gitlab.example.com/?key=query_that_must_not_be_printed"
    _start_refused "${image}" port_invalid "MCP_GITLAB_PORT must be an integer between 1 and 65535" \
        -e MCP_GITLAB_PORT=70000
done

_build_context_without_tests

echo ""
echo "==> Image contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
