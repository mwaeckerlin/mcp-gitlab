- 2026-12-29 **1.0.9**
    - The image holds the server as one executable, `/usr/bin/mcp-gitlab`, and no `node` and no `node_modules`; `mcp-gitlab --health` is the health check.
    - The executable runs under the permission model of Node.js and reads files below `/run` only; a token file elsewhere prevents the start with a message that names the permission model and where to mount the file. Token files of Docker secrets keep working.
    - A GitLab behind a private certificate authority is reached with `NODE_EXTRA_CA_CERTS`, which Node.js reads at its start at any path; mount the CA file below `/run`, such as `/run/secrets/ca.pem`.
    - Breaking change, token files: `GITLAB_TOKEN_FILE` and `MCP_AUTH_TOKEN_FILE` must lie below `/run`. Migration: mount the secret below `/run`, such as `/run/secrets/<name>`, and point the variable at it. Docker and Swarm secrets already lie there. A Kubernetes mount below `/var/run/secrets` and a relative path are refused; mount the secret with a `mountPath` below `/run` and use an absolute path.
    - Breaking change, `NODE_OPTIONS`: it has no effect any more. The earlier image set `NODE_OPTIONS=--use-bundled-ca`, which the executable now carries itself; options a deployment added, such as `--max-old-space-size`, are ignored. There is no replacement, because the options of the executable are fixed.
    - Breaking change, arguments: the executable knows `--health` only; a container argument or a `command:` override ends it with status 2.
    - Migration of a deployment: remove `command:`, `entrypoint:` and `NODE_OPTIONS` from the service.
    - Breaking change, files: `/usr/bin/node`, `/app/dist/*` (also `/app/dist/healthcheck.js`), `/app/node_modules` and `/app/package.json` do not exist any more. A healthcheck override uses `["/usr/bin/mcp-gitlab", "--health"]`.
    - The image ships the list of its bundled npm packages as `/usr/share/sbom/mcp-gitlab.cdx.json`.
    - The lock file takes `hono` to 4.13.26 (a dependency of `@modelcontextprotocol/sdk`, used by the tests), which fixes advisory GHSA-fchq-xxfc-3c5m (AWS Lambda adapters of Hono put the `Host` header unchecked into the request URL); `npm audit` reports 0 vulnerabilities again.

- 2026-12-10 **1.0.8**
    - The token-file instructions clarify that whitespace-only content also prevents startup. The lock description names the runner and its direct npm child.
    - The end-to-end test removes a stack only when its volumes and networks also carry the owner of this checkout, so a test run never deletes the volume or network of another checkout.
    - The image check removes its private image also when the run is interrupted, and a second interrupt during that removal no longer cuts it short.
    - The regression run no longer counts a test group as passed when the files changed while it ran.

- 2026-12-01 **1.0.7**
    - `cross-spawn` 7.1.2 replaces 7.0.6, which carries the critical advisory GHSA-ghv9-86vm-4v8m (command injection on Windows when spawning batch files); `npm audit` reports no vulnerability.

- 2026-12-01 **1.0.6**
    - Image contracts use only container IDs returned by their own successful creation and fail when cleanup fails. Docker errors and nonexecutable programs no longer count as interpreter absence; the build-context check also verifies its command and image-removal status.
    - Image contracts build and check a private checkout tag under a lock, then remove it. Cleanup failures fail a successful check and preserve an earlier failure's status.
    - Regression results retain their source identity. After a repair, only groups not yet successful on the current files run; already successful groups are not repeated. Range results contribute to complete approval.
    - E2E cleanup preserves containers without an owner label, including an unlabelled container listed after this checkout's containers.
    - A failed cleanup stops startup or fails an otherwise successful E2E run, including server removal from a reused GitLab stack. An earlier test failure keeps its exit status.
    - The guide explains authentication from files, local health status, response-header timeouts and the variables passed by the example stack.
    - Runner comments describe the lock shared by the runner and its direct npm child. A new push cancels the earlier pipeline for the same branch.

- 2026-12-01 **1.0.5**
    - A second test run is refused while the first runner or its direct npm child is still running, including after the runner itself was stopped

- 2026-12-01 **1.0.4**
    - The health check of the image reads the host and port exactly as the server does, so a value with surrounding spaces or a blank value no longer leaves a running server unhealthy

- 2026-12-01 **1.0.3**
    - A `GITLAB_URL` that does not parse is reported without its value, so user information or query data in it never reach the log

- 2026-12-01 **1.0.2**
    - The README puts MCP use before administration and groups the security, configuration and troubleshooting instructions under their audience.
    - The health check of the image asks the address and port the server listens on (`MCP_GITLAB_HOST`, `MCP_GITLAB_PORT`, also an IPv6 host), so a container with another port or host turns healthy

- 2026-11-30 **1.0.1**
    - The README and the agent instructions say that GitLab CE 19.6 also checks the permission of the resource a tool acts on, such as «Project: Read» for reading a project, beside «MCP tool: Execute», and what the refusal looks like
    - The end-to-end test gives its fine-grained token «Project: Read» on the personal projects of its user, so it passes against GitLab CE 19.6.2 as it did against 19.5.3

- 2026-11-03 **1.0.0**
    - An agent in a sandbox uses GitLab through the official MCP server of its GitLab instance, with every tool that GitLab version offers, while the GitLab token stays on the server and comes from a Docker secret
    - The server offers the same interface as `mwaeckerlin/mcp-github` and `mwaeckerlin/mcp-gitea`: MCP over HTTP at `/` on port 4000, `/healthz`, and a shared token between sandbox and server
    - A missing or unsuitable GitLab token reaches the agent as the refusal of GitLab, an unreachable GitLab as a message that names the address and the cause
    - A token file that does not exist, is empty, or holds a line break or another control character inside the token stops the start with a message that names the variable and the file, never the token
    - The image carries the agent instructions, has no shell and runs without root; it is built, tested against a real GitLab CE and published for amd64 and arm64
