# Architecture of mwaeckerlin/mcp-gitlab

| Entry | Value |
| --- | --- |
| Reader | Administrators who run the server, developers who change it |
| Subject | The MCP server `mwaeckerlin/mcp-gitlab`, its image and its test stack |
| Basis | [FEATURES.md](FEATURES.md), [TESTS.md](TESTS.md), [README.md](README.md), `Dockerfile`, `src/`, `test/`, the sources of the [test instance](#test-instance), version 19.5.3 |
| Date | 2026-11-03 |

Every external product is named by its function and mapped to its supplier in section 12.2.

## 1. Introduction and Goals

### 1.1 Requirements Overview

The server gives a sandboxed agent the tools of the [MCP server of the code hosting service](#gitlab-mcp-server) while the token of the [code hosting service](#code-hosting-service) stays on the server. The user story:

1. The administrator stores a fine-grained token in a Docker secret, sets `GITLAB_URL` and `GITLAB_TOKEN_FILE`, and `MCP_AUTH_TOKEN_FILE` where other clients can reach the server (F1, F4).
2. The agent connects to `MCP_GITLAB_URL` as it connects to `mcp-github` (F3).
3. It lists the tools and calls one; the server passes each request with the token to `<GITLAB_URL>/api/v4/mcp` and the answer back (F2).
4. A refusal of the code hosting service, an unreachable service or a missing setting comes back as a plain answer without a token (F5, F6, F7).

![mcp-gitlab user story](mcp-gitlab-user-story.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml mcp-gitlab-user-story
hide empty description
state "Server started" as started
state "Degraded" as degraded
state "Tools listed" as listed
state "Tool result" as result
state "Refused" as refused
[*] --> started : GITLAB_URL and\nGITLAB_TOKEN_FILE set
[*] --> degraded : one of them missing
started --> listed : tools/list
listed --> result : tools/call
started --> refused : wrong MCP_AUTH_TOKEN,\nlegacy token
degraded --> refused : any MCP request
result --> [*]
refused --> [*]
@enduml
```

</details>

### 1.2 Quality Goals

| # | Goal | Measured by |
| --- | --- | --- |
| 1 | The agent never holds the token of the [code hosting service](#code-hosting-service) | the client of the end-to-end stack has no token and no route to the code hosting service (F1) |
| 2 | Every tool of the code hosting service is available without a release of this server | the end-to-end suite lists the tools of the version in the stack and calls one (F2) |
| 3 | No request reaches another path of the code hosting service | the server forwards to one fixed address; other paths are 404 (F6) |
| 4 | The tests run against the real service | the end-to-end stack runs the [test instance of the code hosting service](#test-instance) |

### 1.3 Stakeholders

| Who | Expects |
| --- | --- |
| Administrator | one token on one server, the same settings as the sibling servers |
| Agent in a sandbox | the tools of the code hosting service with their schemas, clear refusals |
| Developer | a [test instance of the code hosting service](#test-instance) that sets itself up |

## 2. Architecture Constraints

| Constraint | Consequence |
| --- | --- |
| Images of the family come from `mwaeckerlin/…` | build on `mwaeckerlin/nodejs-build`, runtime on the [headless](#headless) `mwaeckerlin/scratch` with the single executable of the server |
| The runtime has no shell | the `HEALTHCHECK` runs `/usr/bin/mcp-gitlab --health` directly |
| The server runs under the permission model of Node.js | `sea/config.json` fixes `--permission` with the read of `/run`, the network and the bundled CA store, and `execArgvExtension` `none`, so the executable ignores `NODE_OPTIONS`; the Dockerfile bundles `src/main.ts` as an ES module with the global `esbuild` of `mwaeckerlin/nodejs-build` |
| The interface towards the sandbox is the one of `mwaeckerlin/mcp-github` | streamable HTTP of [MCP](#mcp) at `/`, port 4000, `/healthz`, `MCP_AUTH_TOKEN` |
| Tokens come from files | the token of the [code hosting service](#code-hosting-service) only from `GITLAB_TOKEN_FILE`, the shared token from `MCP_AUTH_TOKEN_FILE` or, as in `mwaeckerlin/mcp-github`, from `MCP_AUTH_TOKEN`; Docker secrets in a deployment |
| Images are built and published by the [shared workflow](#shared-workflow) | the caller holds no build logic |

## 3. Context and Scope

### 3.1 Business Context

![mcp-gitlab context](mcp-gitlab-context.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml mcp-gitlab-context
left to right direction
actor "Agent in a sandbox" as agent
actor "Administrator" as admin
node "mcp-gitlab" as server
node "[[#gitlab-mcp-server MCP server of the code hosting service]]" as hosting
agent --> server : MCP requests
admin --> server : GITLAB_URL, GITLAB_TOKEN_FILE,\nMCP_AUTH_TOKEN_FILE
server --> hosting : the same requests\nwith the token
@enduml
```

</details>

| Partner | Exchanged |
| --- | --- |
| Agent | MCP requests over HTTP, with `MCP_AUTH_TOKEN` in the header or the query where set |
| Administrator | the settings in the environment and the token in a secret |
| [MCP server of the code hosting service](#gitlab-mcp-server) | the MCP requests with `Authorization: Bearer <token>`, at `<GITLAB_URL>/api/v4/mcp` |

### 3.2 Technical Context

| Interface | Protocol | Default |
| --- | --- | --- |
| MCP endpoint | HTTP, streamable transport of [MCP](#mcp); `POST` with JSON-RPC, answered with JSON | `MCP_GITLAB_HOST` `0.0.0.0`, `MCP_GITLAB_PORT` 4000 |
| Health | `GET /healthz` without authentication | `ready` or `degraded` |
| Upstream | HTTPS, `POST <GITLAB_URL>/api/v4/mcp` | `GITLAB_TIMEOUT` 120s |

## 4. Solution Strategy

| Goal | Answer |
| --- | --- |
| Token only on the server | the server reads the token from a file and sets it on the request to the code hosting service; the `Authorization` header of the sandbox never passes |
| Every tool of the code hosting service | the server forwards the MCP requests and knows no tool itself |
| One address only | the target is `<GITLAB_URL>/api/v4/mcp`; the path and the query of the request are not forwarded |
| No OAuth flow in the sandbox | the `WWW-Authenticate` challenge of a 401 stays on the server |

## 5. Building Block View

### 5.1 Whitebox Overall System

![mcp-gitlab building blocks](mcp-gitlab-building-blocks.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml mcp-gitlab-building-blocks
package "mwaeckerlin" {
  package "mcp-gitlab" {
    component "Server" as server
    component "Configuration" as config
    component "Token files" as tokens
  }
}
package "Code hosting service" {
  component "[[#gitlab-mcp-server MCP server]]" as api
}
server --> config
config --> tokens
server --> api
@enduml
```

</details>

| Block | Source | Responsibility |
| --- | --- | --- |
| Server | `server.ts` | HTTP, `/healthz`, `MCP_AUTH_TOKEN` compared in constant time, the forwarded headers, the request to the code hosting service with its time limit, errors without tokens |
| Configuration | `config.ts` | reads and checks every variable, stops the start with the name of a wrong variable |
| Token files | `token-file.ts` | reads a token from the file a variable names, with the messages of the sibling servers for a missing, unreadable or empty file, for a line break or another control character inside the token, which no HTTP header can carry, and for two variables set at once |

## 6. Runtime View

### 6.1 A Tool Call

![mcp-gitlab tool call](mcp-gitlab-tool-call.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml mcp-gitlab-tool-call
actor Agent
participant "mcp-gitlab" as server
participant "[[#gitlab-mcp-server MCP server of the code hosting service]]" as hosting
Agent -> server : POST /\ntools/call get_project
server -> server : MCP_AUTH_TOKEN,\nforwarded headers
server -> hosting : POST /api/v4/mcp\nAuthorization: Bearer token
hosting -> server : JSON-RPC result or refusal
server -> Agent : the same status and body
@enduml
```

</details>

### 6.2 Degraded Mode

Without `GITLAB_TOKEN_FILE` the server starts, `/healthz` reports `degraded`, and every MCP request reaches the [code hosting service](#code-hosting-service) without a token, which answers 401. Without `GITLAB_URL` the server answers every MCP request with 503 `gitlab_not_configured`.

## 7. Deployment View

### 7.1 Stacks

| File | Use |
| --- | --- |
| `docker-compose.yml` | one server with the token from the secret file `gitlab_token`, published on port 4000 of every address of the host, or of `BIND_ADDRESS` where it names one |
| `test/docker-compose.yml` | the [test instance of the code hosting service](#test-instance) from its published image, set up by `test/gitlab/setup.sh` and `setup.rb`, which `tests/e2e.sh` copies into it; the tokens it generates lie in a volume that the four servers read as `/run/secrets`; a test client on its own internal network |

Where the agent reaches the server over a network of the [container engine](#container-engine), no port is published at all.

### 7.2 Build and Publishing

The [shared workflow](#shared-workflow) builds the image on every push to `master`, on a schedule when a parent image changed, and once a week, runs `npm test` per architecture, and publishes it for amd64 and arm64 to the [image registry](#image-registry).

## 8. Cross-cutting Concepts

### 8.1 Security

- The token of the code hosting service lives in a file on the server; the sandbox knows only `MCP_GITLAB_URL` and `MCP_AUTH_TOKEN`.
- If neither `MCP_AUTH_TOKEN` nor `MCP_AUTH_TOKEN_FILE` is configured, the server accepts every request. The sample stack publishes its port on every address of the host unless `BIND_ADDRESS` names one, so a stack without a token sets `BIND_ADDRESS=127.0.0.1`.
- An `http://` address in `GITLAB_URL` sends the token unencrypted and belongs on a closed network only.
- The code hosting service decides what a call may do; the agent can do what the owner of the token may do.

### 8.2 Agent Instructions

`SKILL.md` ships in the image at `/app/skills/mcp-gitlab/SKILL.md`.

### 8.3 Tests

`npm test` runs, through `tests/regression.mjs`, the docs contract, the compose contract, the type check and the unit tests, the dependency audit, the image contract and the end-to-end suite against the [test instance of the code hosting service](#test-instance); a failed group does not stop the others, and an interrupted run resumes from its journal. [TESTS.md](TESTS.md) maps every test to its feature.

## 9. Architecture Decisions

| # | Decision | Reason | Cost |
| --- | --- | --- | --- |
| 9.1 | Forward to the [MCP server of the code hosting service](#gitlab-mcp-server) instead of an own server on its REST API | the code hosting service offers it in every tier and in its community edition, with its own tools, authorization and toolsets | the tools are the ones of the running version; an older version offers fewer |
| 9.2 | Forward HTTP instead of an MCP server and client of its own | no tool, schema or protocol version has to be known here | the server checks no tool arguments; the code hosting service does |
| 9.3 | Fine-grained token | the code hosting service refuses legacy, project and group tokens at its MCP server | the token is made in the user settings of the code hosting service |
| 9.4 | A [test instance of the code hosting service](#test-instance) in the test stack | the forwarding is measured against the service it forwards to | several minutes to start and several GB of memory per run |
| 9.5 | The token of the code hosting service from a file only | a token in the environment shows in `docker inspect` and in every process of the container | an operator of the sibling servers who sets `GITHUB_TOKEN` finds no `GITLAB_TOKEN` |
| 9.6 | The test instance runs from its published image, and the setup scripts are copied into the running container | the stack builds nothing on top of the image, so a build never asks the [image registry](#image-registry) for it | `tests/e2e.sh` starts the instance, copies and runs the setup before the test client starts |

## 10. Quality Requirements

### 10.1 Quality Scenarios

| # | Stimulus | Expected reaction | Test |
| --- | --- | --- | --- |
| 10.1.1 | a request without `MCP_AUTH_TOKEN` where one is set | 401 of mcp-gitlab, the code hosting service is not asked | `test/e2e.mjs` |
| 10.1.2 | a legacy token on the server | 403 of the code hosting service | `test/e2e.mjs` |
| 10.1.3 | the code hosting service does not answer | 502 with address and cause, without token | `src/server.test.ts` |
| 10.1.4 | the image starts without the code hosting service and without a network | healthy from its own `HEALTHCHECK` | `healthy_without_gitlab` |
| 10.1.5 | the code hosting service answers with an OAuth challenge or a redirect | the challenge and the target of the redirect stay on the server | `src/server.test.ts`, `test/e2e.mjs` |

## 11. Risks and Technical Debt

### 11.1 Risks

| Risk | Effect | What reduces it |
| --- | --- | --- |
| The token allows more than the agent needs | the agent can act with all rights of the user | a user of its own for the agent, member only of the projects it needs |
| The token query parameter `token` | it can land in the log of a proxy | the `Authorization: Bearer` header |
| the code hosting service renames or removes a tool | the agent finds it no more | `tools/list` names the tools of the running version |

### 11.2 Technical Debt

- Tests live in two directories, `test/` for the end-to-end stack and `tests/` for the contracts and the run, as in the sibling servers.

## 12. Glossary

### 12.1 Terms

| Term | Meaning |
| --- | --- |
| <a id="mcp"></a>MCP | the Model Context Protocol, over which an agent lists and calls tools |
| <a id="headless"></a>Headless | an image without a shell, without busybox and without perl |
| <a id="shared-workflow"></a>Shared workflow | `mwaeckerlin/scratch/.github/workflows/docker-image.yml`, called by `.github/workflows/docker.yml`, running on the [CI service](#ci-service) |

### 12.2 Logical Designations

<table>
<thead><tr><th>Logical designation</th><th>Description</th><th>Company in the UK</th><th>Company in Switzerland</th></tr></thead>
<tbody>
<tr><td><a id="code-hosting-service"></a>Code hosting service</td><td>GitLab, self-managed or GitLab.com, at <code>GITLAB_URL</code></td><td colspan="2">GitLab Inc.</td></tr>
<tr><td><a id="test-instance"></a>Test instance of the code hosting service</td><td>GitLab Community Edition, the image <code>gitlab/gitlab-ce</code></td><td colspan="2">GitLab Inc.</td></tr>
<tr><td><a id="gitlab-mcp-server"></a>MCP server of the code hosting service</td><td>the MCP server of GitLab at <code>/api/v4/mcp</code></td><td colspan="2">GitLab Inc.</td></tr>
<tr><td><a id="container-engine"></a>Container engine</td><td>Docker Engine, which runs the image and the test stack</td><td colspan="2">Docker, Inc.</td></tr>
<tr><td><a id="image-registry"></a>Image registry</td><td>Docker Hub, where the image is published</td><td colspan="2">Docker, Inc.</td></tr>
<tr><td><a id="ci-service"></a>CI service</td><td>GitHub Actions, which runs the shared workflow</td><td colspan="2">GitHub, Inc.</td></tr>
</tbody>
</table>
