# Changelog

- 2026-11-03 **1.0.0**
    - An agent in a sandbox uses GitLab through the official MCP server of its GitLab instance, with every tool that GitLab version offers, while the GitLab token stays on the server and comes from a Docker secret
    - The server offers the same interface as `mwaeckerlin/mcp-github` and `mwaeckerlin/mcp-gitea`: MCP over HTTP at `/` on port 4000, `/healthz`, and a shared token between sandbox and server
    - A missing or unsuitable GitLab token reaches the agent as the refusal of GitLab, an unreachable GitLab as a message that names the address and the cause
    - A token file that does not exist, is empty, or holds a line break or another control character inside the token stops the start with a message that names the variable and the file, never the token
    - The image carries the agent instructions, has no shell and runs without root; it is built, tested against a real GitLab CE and published for amd64 and arm64
