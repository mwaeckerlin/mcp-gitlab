---
name: mcp-gitlab
description: Use this skill for GitLab from a sandboxed agent — projects, merge requests, work items, repository files, commits and pipelines through the official MCP server of GitLab, reached over mcp-gitlab, without a GitLab token in the sandbox.
---

# MCP GitLab

The server `mcp-gitlab` forwards MCP requests to the official MCP server of a GitLab instance (`<GITLAB_URL>/api/v4/mcp`) and adds the GitLab token on its side. Every tool comes from GitLab itself; `tools/list` names them and describes their arguments.

## Purpose (sandbox perspective)

- The agent uses only `MCP_GITLAB_URL`, and `MCP_AUTH_TOKEN` where it is set.
- Only the server holds the GitLab token. It never enters the sandbox, a prompt or a tool argument.
- What the agent may do in GitLab is what the user who owns the token may do.

## Local installation

- **Source file in the repository:** `<repository-root>/SKILL.md`
- **In the image:** `/app/skills/mcp-gitlab/SKILL.md`
- **Installed skill file (active location):** `~/.openclaw/workspace/skills/mcp-gitlab/SKILL.md`; another copy does not activate the skill.

Installation: create `~/.openclaw/workspace/skills/mcp-gitlab/`, copy this file to exactly `~/.openclaw/workspace/skills/mcp-gitlab/SKILL.md`, overwrite in place, verify with `openclaw skills list` and `openclaw skills detail mcp-gitlab`.

## First step

1. `echo "$MCP_GITLAB_URL"` shows the server, for example `http://mcp-gitlab:4000`. Empty: stop, the skill cannot be used.
2. Where `MCP_AUTH_TOKEN` is set, every MCP request carries `Authorization: Bearer $MCP_AUTH_TOKEN`.
3. `GET $MCP_GITLAB_URL/healthz` answers `ready`. `degraded` names what the server lacks: without `GITLAB_TOKEN_FILE` GitLab refuses every request, without `GITLAB_URL` there is no GitLab to forward to.
4. `tools/list` before the first call: the names, the descriptions and the argument schemas come from GitLab and change with its version.

## Transport

- MCP over HTTP, `POST` of JSON-RPC to `$MCP_GITLAB_URL/`, with `Accept: application/json, text/event-stream`.
- GitLab answers `GET` with 405 and `DELETE` with 404: there is no event stream and no session to end, every answer comes as JSON with its request.
- Three request headers choose the tools: `X-Gitlab-Enabled-Mcp-Server-Toolsets` names toolsets such as `ci`, `X-Gitlab-Enabled-Mcp-Server-Tools` names single tools, `X-Gitlab-Mcp-Server-Tool-Name-Prefix` puts a prefix such as `gitlab_` before every tool name.

## Working with the tools

- Most tools name a project by `project_id`, its numeric id or its full path such as `group/project`, or by its `url`, exactly one of them; a few, such as `get_pipeline` and `get_job`, take the project as `id`. The schema in `tools/list` says which.
- Reading tools start with `get_`, `list_` or `search`, writing tools with `save_`, `add_`, `accept_`, `link_` or `fork_`; GitLab marks the reading ones with `readOnlyHint: true`.
- A tool that fails returns a result with `isError: true` and the message of GitLab, for example «Tool execution failed: Project 'group/project' not found or inaccessible». An unknown tool name returns the JSON-RPC error -32602 `Invalid params`.

Example, read a project:

```json
{ "name": "get_project", "arguments": { "project_id": "mwaeckerlin/mcp-gitlab" } }
```

## Troubleshooting

| Answer | Cause | Action |
|---|---|---|
| HTTP 401 `{"error":"unauthorized"}` | `MCP_AUTH_TOKEN` missing or wrong | send `Authorization: Bearer $MCP_AUTH_TOKEN` |
| HTTP 401 from GitLab | the server has no GitLab token, or GitLab does not know it | the operator sets `GITLAB_TOKEN_FILE` |
| HTTP 403 `{"message":"403 Forbidden"}` | the token is a legacy, project or group token | the operator uses a fine-grained token with «MCP tool: Execute» |
| tool result `Access denied: This operation requires a fine-grained personal access token with the following permissions: [...]` | the token lacks the permission of the resource the tool acts on | the operator adds the named permissions to the token |
| HTTP 403 `MCP server disabled for this instance` | the GitLab administrator switched the MCP server off | the administrator allows «Allow access to the MCP server» in the instance settings |
| HTTP 502 `gitlab_unreachable` | GitLab did not answer | retry later; the message names the cause |
| HTTP 503 `gitlab_not_configured` | `GITLAB_URL` is not set on the server | the operator sets `GITLAB_URL` |

## Safe operating rules

- Never put a GitLab token into a prompt, a tool argument or the sandbox.
- Keep list calls bounded with the paging arguments the tool offers.
- Read before writing: `get_*` or `list_*` first, then `save_*`.
