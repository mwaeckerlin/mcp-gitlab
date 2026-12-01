- 2026-12-01 **1.0.5**
    - A second `npm test` of the project is refused for as long as any test process of the first run still lives, also after the first `npm test` itself was stopped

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
