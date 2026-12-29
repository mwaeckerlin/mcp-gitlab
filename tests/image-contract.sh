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

# the files of the image, read from outside the image: IMAGE_FILES holds the
# paths `docker export` lists, SKILL_SHIPPED and SBOM_SHIPPED the content of
# the agent instructions and of the SBOM, which `docker cp` reads
_image_files() {
    local image="$1" output id
    IMAGE_FILES="" SKILL_SHIPPED="" SBOM_SHIPPED=""
    if ! output=$(docker create --name "mcp-gitlab-files-$$" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none "${image}" 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_files_listed" "the container could not be created: ${output}"
        return 1
    fi
    id="${CONTAINER_ID}"
    if ! IMAGE_FILES=$(docker export "${id}" | tar -t); then
        _fail "${image}_files_listed" "docker export of the container failed"
        _remove_container "${id}" "${image}_files_listed"
        return 1
    fi
    SKILL_SHIPPED=$(docker cp "${id}:/app/skills/mcp-gitlab/SKILL.md" - 2> /dev/null | tar -xO)
    SBOM_SHIPPED=$(docker cp "${id}:/usr/share/sbom/mcp-gitlab.cdx.json" - 2> /dev/null | tar -xO)
    _remove_container "${id}" "${image}_files_listed"
}

# a path of IMAGE_FILES that matches the extended regular expression fails the case
_absent() {
    local image="$1" pattern="$2" name="$3" found
    found=$(grep -m 3 -E "${pattern}" <<< "${IMAGE_FILES}")
    if [[ -n "${found}" ]]; then
        _fail "${image}_no_${name}" "the image carries ${found//$'\n'/, }"
    else
        _pass "${image}_no_${name}"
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
# /run/secrets/token, below /run, with `docker cp` before the start, so the image itself reads a
# token file of a given content without a host mount. CONTAINER_ARGUMENT, where set,
# is the one argument the executable gets.
_start_refused() {
    local image="$1" name="$2" expected="$3"
    shift 3
    local container output status waited source
    if ! output=$(docker create --name "mcp-gitlab-refused-$$-${name}" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none "$@" "${image}" ${CONTAINER_ARGUMENT:+"${CONTAINER_ARGUMENT}"} 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the container could not be created: ${output}"
        return
    fi
    container="${CONTAINER_ID}"
    if [[ -n "${TOKEN_FILE_CONTENT+set}" ]]; then
        source=$(mktemp)
        printf '%s' "${TOKEN_FILE_CONTENT}" > "${source}"
        chmod 644 "${source}"
        output=$(docker cp "${source}" "${container}:/run/secrets/token" 2>&1)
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
    elif [[ -n "${EXPECTED_STATUS:-}" && "${status}" != "${EXPECTED_STATUS}" ]]; then
        _fail "${image}_${name}" "ended with status ${status} instead of ${EXPECTED_STATUS}: ${output}"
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

# A private certificate authority: NODE_EXTRA_CA_CERTS names a file that Node.js
# reads in its startup code, outside the permission model, so it works at any
# path; the documented place is below /run, such as /run/secrets/ca.pem. The
# server shares the network of a probe container that runs a Node.js HTTPS
# server with a certificate of a test CA for localhost, sends the server a
# request, which it forwards to that HTTPS server as GitLab, and prints what
# comes back. CA_DIRECTORY holds the test CA. With the variable, the request
# reaches the probe; without it the request fails; the warning Node.js prints
# for an extra certificate file it cannot read stays out.
CA_DIRECTORY=""
_private_ca() {
    local image="$1" name="$2" with_ca="$3"
    local probe server output status result logs trust
    # without the CA file the check asks for the certificate error: the HTTP client of
    # Node.js names it in its debug output
    if [[ -n "${with_ca}" ]]; then
        trust=(-e NODE_EXTRA_CA_CERTS=/run/secrets/ca.pem)
    else
        trust=(-e NODE_DEBUG=undici)
    fi
    if [[ -z "${CA_DIRECTORY}" ]]; then
        CA_DIRECTORY=$(mktemp -d)
        mkdir "${CA_DIRECTORY}/probe"
        if ! (cd "${CA_DIRECTORY}" && node "${CONTRACT_ROOT}/tests/make-test-certs.cjs" 2>&1) > /dev/null; then
            _fail "${image}_${name}" "the test certificates could not be made"
            return
        fi
        mv "${CA_DIRECTORY}/localhost.pem" "${CA_DIRECTORY}/localhost.key" "${CA_DIRECTORY}/probe/"
        cp "${CONTRACT_ROOT}/tests/private-ca-probe.mjs" "${CA_DIRECTORY}/probe/probe.mjs"
        chmod -R a+rX "${CA_DIRECTORY}"
    fi
    if ! output=$(docker create --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --entrypoint node mwaeckerlin/nodejs-build /tmp/probe/probe.mjs 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the probe container could not be created: ${output}"
        return
    fi
    probe="${CONTAINER_ID}"
    if ! output=$(docker cp "${CA_DIRECTORY}/probe" "${probe}:/tmp/probe" 2>&1); then
        _fail "${image}_${name}" "the probe files could not be copied: ${output}"
        _remove_container "${probe}" "${image}_${name}"
        return
    fi
    if ! output=$(docker create --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network "container:${probe}" -e GITLAB_URL=https://localhost:8443 "${trust[@]}" "${image}" 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the container could not be created: ${output}"
        _remove_container "${probe}" "${image}_${name}"
        return
    fi
    server="${CONTAINER_ID}"
    if [[ -n "${with_ca}" ]] && ! output=$(docker cp "${CA_DIRECTORY}/test-ca.pem" "${server}:/run/secrets/ca.pem" 2>&1); then
        _fail "${image}_${name}" "the CA file could not be copied into the container: ${output}"
        _remove_container "${server}" "${image}_${name}"
        _remove_container "${probe}" "${image}_${name}"
        return
    fi
    # the probe holds the network, so it starts first
    if ! output=$(docker start "${probe}" 2>&1) || ! output=$(docker start "${server}" 2>&1); then
        _fail "${image}_${name}" "a container could not be started: ${output}"
        _remove_container "${server}" "${image}_${name}"
        _remove_container "${probe}" "${image}_${name}"
        return
    fi
    status=$(timeout -k 5 900 docker wait "${probe}" 2>&1)
    result=$(docker logs "${probe}" 2>&1)
    logs=$(docker logs "${server}" 2>&1)
    _remove_container "${server}" "${image}_${name}"
    _remove_container "${probe}" "${image}_${name}"
    if [[ "${status}" != "0" ]]; then
        _fail "${image}_${name}" "the probe ended with «${status}»: ${result}"
    elif [[ "${logs}" == *"Ignoring extra certs"* ]]; then
        _fail "${image}_${name}" "Node.js ignored the extra certificate file: ${logs}"
    elif [[ -n "${with_ca}" && "${result}" != *private-ca-marker* ]]; then
        _fail "${image}_${name}" "the request did not reach the HTTPS server of the private CA: ${result}"
    elif [[ -z "${with_ca}" && "${result}" == *private-ca-marker* ]]; then
        _fail "${image}_${name}" "the request reached the HTTPS server without the CA file: ${result}"
    elif [[ -z "${with_ca}" && ! "${result}${logs}" =~ (unable\ to\ verify\ the\ first\ certificate|unable\ to\ get\ local\ issuer\ certificate|self[- ]signed\ certificate) ]]; then
        _fail "${image}_${name}" "the request failed for another reason than the certificate: ${result} ${logs}"
    else
        _pass "${image}_${name}"
    fi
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
    # the server is a single executable: no separate Node.js, no installed packages
    _no_interpreter "${image}" /usr/bin/node node -e 1
    if _image_files "${image}"; then
        if grep -q -x "usr/bin/mcp-gitlab" <<< "${IMAGE_FILES}"; then
            _pass "${image}_executable_shipped"
        else
            _fail "${image}_executable_shipped" "/usr/bin/mcp-gitlab missing"
        fi
        _absent "${image}" '(^|/)node_modules(/|$)' node_modules
        # the agent instructions ship with the server, identical to SKILL.md here
        if [[ "${SKILL_SHIPPED}" == "$(cat "$(dirname "$0")/../SKILL.md")" ]]; then
            _pass "${image}_skill_shipped"
        else
            _fail "${image}_skill_shipped" "/app/skills/mcp-gitlab/SKILL.md missing or different from SKILL.md"
        fi
        # the list of bundled packages ships for Trivy; the server bundles no package, and no package of the build alone appears
        if [[ "${SBOM_SHIPPED}" != *'"bomFormat": "CycloneDX"'* ]]; then
            _fail "${image}_sbom_shipped" "/usr/share/sbom/mcp-gitlab.cdx.json is missing or no CycloneDX list"
        elif [[ "${SBOM_SHIPPED}" == *'pkg:npm/typescript@'* || "${SBOM_SHIPPED}" == *'pkg:npm/tsx@'* ]]; then
            _fail "${image}_sbom_shipped" "the SBOM lists typescript or tsx, packages of the build alone"
        else
            _pass "${image}_sbom_shipped"
        fi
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
    # --health is the only argument of the executable; the old command of the
    # image, a path of a script, ends with status 2 as well
    EXPECTED_STATUS=2 CONTAINER_ARGUMENT=dist/server.js \
        _start_refused "${image}" unknown_argument "Unknown argument dist/server.js; the only argument is --health"
    # a setting that cannot serve stops the start with a message that names the
    # variable and, for a file, the path; a token value never appears in it
    _start_refused "${image}" token_file_missing "GITLAB_TOKEN_FILE names /run/secrets/gitlab_token, which cannot be read: it does not exist" \
        -e GITLAB_TOKEN_FILE=/run/secrets/gitlab_token
    TOKEN_FILE_CONTENT='' \
        _start_refused "${image}" token_file_empty "GITLAB_TOKEN_FILE names /run/secrets/token, which is empty" \
        -e GITLAB_TOKEN_FILE=/run/secrets/token
    _start_refused "${image}" token_file_directory "GITLAB_TOKEN_FILE names /run/secrets, which cannot be read: it is a directory" \
        -e GITLAB_TOKEN_FILE=/run/secrets
    TOKEN_FILE_CONTENT=$'glpat_value_that_must_not_be_printed\nsecond_line_that_must_not_be_printed\n' \
        _start_refused "${image}" token_file_line_break "GITLAB_TOKEN_FILE names /run/secrets/token, which holds a line break inside the token" \
        -e GITLAB_TOKEN_FILE=/run/secrets/token
    _start_refused "${image}" auth_token_and_auth_token_file "MCP_AUTH_TOKEN and MCP_AUTH_TOKEN_FILE are both set" \
        -e MCP_AUTH_TOKEN=value_that_must_not_be_printed -e MCP_AUTH_TOKEN_FILE=/dev/null
    # the permission model lets the server read below /run only:
    # a token file elsewhere is refused by Node.js itself, and a NODE_OPTIONS
    # value does not widen that
    _start_refused "${image}" token_file_outside_the_permitted_directory "GITLAB_TOKEN_FILE names /etc/hostname, which cannot be read: the permission model of the image lets the server read token files below /run only (ERR_ACCESS_DENIED); mount the file below /run, such as /run/secrets/<name>, and point GITLAB_TOKEN_FILE at it" \
        -e GITLAB_TOKEN_FILE=/etc/hostname
    _start_refused "${image}" auth_token_file_outside_the_permitted_directory "MCP_AUTH_TOKEN_FILE names /etc/hostname, which cannot be read: the permission model of the image lets the server read token files below /run only (ERR_ACCESS_DENIED); mount the file below /run, such as /run/secrets/<name>, and point MCP_AUTH_TOKEN_FILE at it" \
        -e MCP_AUTH_TOKEN_FILE=/etc/hostname
    _start_refused "${image}" node_options_do_not_widen_the_permissions "GITLAB_TOKEN_FILE names /etc/hostname, which cannot be read: the permission model of the image lets the server read token files below /run only (ERR_ACCESS_DENIED)" \
        -e GITLAB_TOKEN_FILE=/etc/hostname -e "NODE_OPTIONS=--allow-fs-read=*"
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
    # a GitLab behind a private certificate authority
    _private_ca "${image}" private_ca_with_extra_certs yes
    _private_ca "${image}" private_ca_without_extra_certs ""
done

[[ -n "${CA_DIRECTORY}" ]] && rm -rf "${CA_DIRECTORY}"

_build_context_without_tests

echo ""
echo "==> Image contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
