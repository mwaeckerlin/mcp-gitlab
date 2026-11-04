#!/bin/bash
# Runs as root inside the GitLab of the test stack, copied there by tests/e2e.sh:
# waits until GitLab answers, lets setup.rb write the tokens as the user git,
# hands them to the volume /tokens, readable for the mcp-gitlab servers, and
# marks the setup as done for the health check.
set -euo pipefail

# GitLab reports no event when its start is over, so /-/readiness is asked every
# 5s; it answers 200 once the database, Redis and Puma serve, while the health
# check of the image already reports healthy before Rails can start. 15 min is
# the bound for a first start on a loaded machine
for _ in $(seq 1 180); do
    curl -fsS --max-time 10 http://localhost/-/readiness > /dev/null 2>&1 && break
    sleep 5
done
curl -fsS --max-time 10 http://localhost/-/readiness

work=/var/opt/gitlab/mcp-gitlab-tokens
install -d -o git -m 700 "${work}"
gitlab-rails runner /assets/mcp-gitlab-setup.rb "${work}"
for token in gitlab_token gitlab_legacy_token; do
    install -m 444 "${work}/${token}" "/tokens/${token}"
done
touch /var/opt/gitlab/mcp-gitlab-setup-done
