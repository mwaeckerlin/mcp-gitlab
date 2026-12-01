#!/usr/bin/env bash
# Runs a check script against an image built for this checkout alone.
#
# The image contract inspects and runs the image it gets. The product tag is
# shared by every checkout and every build on this machine, so another build
# could replace it between the build and the check. This script builds the
# Dockerfile of the checkout under a tag of the checkout, hands that tag to the
# check script as its argument, and removes the tag afterwards; a removal that
# fails turns a passed check red. One image check of a checkout runs at a time,
# under the flock of build/image-check.lock (IMAGE_CHECK_LOCK_FILE). The build
# for the publication (`npm run build`) is not touched.
#
# Usage: tests/with-image.sh <image> <check script>

set -uo pipefail
cd "$(dirname "$0")/.."

IMAGE="${1:?usage: tests/with-image.sh <image> <check script>}"
SCRIPT="${2:?usage: tests/with-image.sh <image> <check script>}"
OWNER="$(printf '%s' "$(pwd -P)" | sha256sum | cut -c1-8)"
TAG="${IMAGE}:check-${OWNER}"
LOCK="${IMAGE_CHECK_LOCK_FILE:-build/image-check.lock}"

mkdir -p "$(dirname "${LOCK}")"
exec 9> "${LOCK}"
if ! flock -n 9; then
    echo "FAIL  another image check of this checkout runs"
    exit 1
fi

docker build --tag "${TAG}" . || exit 1
bash "${SCRIPT}" "${TAG}"
STATUS=$?
if ! docker image rm "${TAG}" > /dev/null; then
    echo "FAIL  the image ${TAG} could not be removed" >&2
    [[ ${STATUS} -ne 0 ]] || STATUS=1
fi
exit "${STATUS}"
