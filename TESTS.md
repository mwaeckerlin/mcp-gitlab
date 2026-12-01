# Tests

Register of all tests, sorted by the [FEATURES.md](FEATURES.md) number each test covers. `npm test` runs everything, locally and in the pipeline. The end-to-end suite runs against a real GitLab CE in Docker, on internal networks, so no test needs a real GitLab token or reaches a GitLab outside the stack. The guard `tests/docs-contract.sh` fails when a feature has no test entry here or a test carries a skip marker.

## Regression Run

`npm test` runs `tests/regression.mjs`, which starts the groups below in this order, each as its own npm script; a failed group does not stop the groups after it. No group requires the success of another, because each builds what it uses itself.

| Position | ID | Script | Prerequisites | Fixture |
| --- | --- | --- | --- | --- |
| 1 | `docs` | `npm run test:docs` | none | the files of the repository |
| 2 | `compose` | `npm run test:compose` | none | `docker compose config` of `docker-compose.yml` with an empty env file |
| 3 | `unit` | `npm run test:unit` | none | temporary files and local HTTP servers on free ports, removed by each test |
| 4 | `lock` | `npm run test:lock` | none | a temporary project with its own `package.json` and journal, and a fake `docker`, removed by the test |
| 5 | `audit` | `npm run test:audit` | none | `package-lock.json` |
| 6 | `image` | `npm run test:image` | none | a private build named `mwaeckerlin/mcp-gitlab:check-<checkout hash>`, containers without a network; the tag is removed after checking |
| 7 | `e2e` | `npm run test:e2e` | none | the GitLab of `test/docker-compose.yml` that `npm run test:e2e:up` set up for this checkout, reused and left standing; without one a stack of the run under its own project name, removed with its volumes and images at the end; the servers and the test client are built and started fresh in every run |

The journal `build/regression.json` (or the file `REGRESSION_JOURNAL` names) records each running group and its result with the identity of the tested files. `npm test` first runs groups with a missing or failed result, then catches up groups whose successful result belongs to an older source state. A group already successful on the current files keeps its result. The runner prints `APPROVED` when every group has passed on those files. It resumes an interrupted group from the recorded journal and writes updates atomically. A journal from the earlier format or another group inventory starts a fresh record.

- `npm run test:list` lists the groups with position, ID and prerequisites.
- `npm test -- --from <ID or position> --to <ID or position>` selects an inclusive range, such as `npm test -- --from unit --to image`. Its results contribute to approval of the complete inventory; a successful selection alone does not establish that every group has passed.
- A single group runs alone with its script, such as `npm run test:e2e`.
- `npm run test:e2e:up` starts and sets up the GitLab of the end-to-end stack and leaves it standing, `npm run test:e2e:down` removes the stack with its volumes. Between the two, every `npm run test:e2e` and every `npm test` reuses that GitLab: a double check that switches a line in the server and runs the end-to-end group in each phase starts GitLab once, and each phase only builds the image of the server again.
- The unit tests run in at most 2 processes (`--test-concurrency=2`).

## Lock of the regression run

- **F7** `tests/e2e-ownership.sh` › failed_down_ends_…_without_a_start, cold_failed_removal_turns_a_green_run_red, cold_red_run_keeps_its_status_after_a_failed_removal, warm_failed_server_removal_turns_a_green_run_red_and_keeps_gitlab and warm_red_run_keeps_its_status_after_a_failed_server_removal — cleanup failure prevents startup or fails a successful run. A reused GitLab stays running, and an earlier client failure retains its exit status.

`npm run test:lock` runs three scripts. `tests/regression-lock.mjs` drives the actual runner in a temporary project. The runner and its direct npm child share the locked file through descriptor 3; stopping only the runner leaves admission closed while that npm child runs. `tests/regression-cycle.mjs` checks execution order with a fake npm command. `tests/e2e-ownership.sh` checks the actual E2E runner with a fake Docker command and starts no stack.

- **F7** `tests/regression-cycle.mjs` › failure_does_not_stop_the_other_groups, repair_first_then_catch_up_of_the_groups_green_on_other_files, approved_once_every_group_passed_on_the_current_files, nothing_runs_again_on_the_same_files, catch_up_of_the_groups_before_the_interruption and resume_runs_the_interrupted_group_and_the_rest — real CLI invocations compare the exact group order across failure, a source change, repair and catch-up. The resume case marks the journal after a range run; it does not terminate a real test process.

- **F7** `tests/regression-lock.mjs` › one_of_five_simultaneous_invocations_runs — five invocations started at the same moment: one runs to the end, four are refused with exit 2 and the message «another regression of this project runs».
- **F7** `tests/regression-lock.mjs` › paused_holder_keeps_its_lock, paused_holder_finishes_after_it_continues — a run stopped with SIGSTOP for 4s keeps its lock, a second invocation is refused, and the run ends with 0 after SIGCONT (regression: a paused live holder was taken for dead after the age of its lock file).
- **F7** `tests/regression-lock.mjs` › lock_free_after_a_normal_end, leftover_lock_file_does_not_hold_the_lock — a normal end frees the lock for the next invocation, and the lock file that stays behind holds nothing.
- **F7** `tests/regression-lock.mjs` › lock_stays_while_a_descendant_of_a_killed_run_runs, lock_free_after_the_descendant_of_a_killed_run_ended — after the main process was ended with SIGTERM while its test process still ran (a marker file shows it running), a second invocation is refused with exit 2; once the test process has ended, the next invocation runs (regression: the lock belonged to a helper that ended with the main process, so a second run could start beside the test process that was still running).
- **F7** `tests/e2e-ownership.sh` › failed_listing_keeps_the_stack_on_down, failed_listing_keeps_the_stack_on_up — when `docker ps` fails, `tests/e2e.sh down` and `up` change nothing and say that the containers could not be listed (regression: an empty failed listing counted as «no foreign container»).
- **F7** `tests/e2e-ownership.sh` › container_of_another_owner_keeps_the_stack, own_containers_are_removed — a container with another owner label keeps the stack; the stack of the checkout is removed.
- **F7** `tests/e2e-ownership.sh` › unlabelled_container_keeps_the_stack, own_then_unlabelled_container_keeps_the_stack — a missing owner label preserves the stack, including a container listed after this checkout's containers.
- **F7** `tests/e2e-ownership.sh` › down_changes_nothing_while_the_lock_is_held, up_changes_nothing_while_the_lock_is_held — while another command holds the lock of the checkout, `down` and `up` change no stack (regression: they ran before the lock was taken).
- **F7** `tests/e2e-ownership.sh` › image_check_runs_against_a_private_build_that_is_removed_afterwards, failed_image_build_runs_no_check, failed_image_removal_turns_a_passed_check_red, failed_check_keeps_its_status_after_a_failed_image_removal and image_check_builds_nothing_while_the_lock_is_held — the actual image wrapper passes its private build to the check, preserves failure status and holds its lock through build, check and removal.
- **F7** `tests/e2e-ownership.sh` › contract_create_conflict_fails_the_case_and_removes_nothing, contract_create_without_an_id_fails_the_case_and_removes_nothing, contract_run_conflict_fails_the_case_and_removes_nothing, contract_refusal_uses_and_removes_its_container_by_id and contract_health_case_inspects_and_removes_its_container_by_id — actual image-contract functions use only IDs returned by successful creation and preserve existing conflicting containers.
- **F7** `tests/e2e-ownership.sh` › contract_failed_removal_fails_beside_a_passed_refusal, contract_failed_removal_keeps_a_red_case_red and contract_failed_removal_fails_beside_a_passed_health_case — owned-container cleanup failures remain visible in contract results.
- **F7** `tests/e2e-ownership.sh` › contract_interpreter_absent_on_status_127, contract_status_126_shows_no_absence, contract_status_125_shows_no_absence and contract_interpreter_that_runs_fails — a Docker failure or an executable that cannot be invoked does not establish interpreter absence.
- **F10** `tests/e2e-ownership.sh` › contract_build_context_passes_on_a_clean_stage, contract_build_context_run_failure_fails_the_case and contract_build_context_removal_failure_fails_the_contract — the real build-context function checks execution and owned-image removal as well as file-list output.

## End-to-end against GitLab CE

`npm run test:e2e` runs `tests/e2e.sh`: the stack of `test/docker-compose.yml` with the image `gitlab/gitlab-ce`, reused where `npm run test:e2e:up` set it up and started fresh otherwise, into which `tests/e2e.sh` copies `test/gitlab/setup.sh` and `test/gitlab/setup.rb`. They allow access to the MCP server, create the user `mcp-tester`, the private project `mcp-tester/mcp-probe`, a fine-grained token with «MCP tool: Execute» and «Project: Read» on the personal projects of the user, and a legacy token with the scope `api`, which GitLab generates itself, and write both tokens into a volume that the servers read as `/run/secrets`. Four mcp-gitlab servers run beside it (fine-grained token, legacy token, no token, fine-grained token behind `MCP_AUTH_TOKEN_FILE`), and `test/e2e.mjs` runs in a test client that reaches only the mcp-gitlab servers. The service `mcp-gitlab` builds the image of the server once, the other three servers run it; the servers and the test client are started fresh in every run. A stack the run started itself is removed with its volumes afterwards, whatever the result; a reused GitLab stays, and only the servers are removed. Against GitLab CE 19.5.3 the whole group took 280s; the slowest single answer of GitLab, an `initialize`, took 225ms, and every request of `test/e2e.mjs` has a bound of 60s.

- **F1** `test/e2e.mjs` › test client → holds no GitLab token, test client → has no route to GitLab — every positive check below reaches GitLab through mcp-gitlab with the token from `GITLAB_TOKEN_FILE`.
- **F1, F2** `test/e2e.mjs` › tools/call get_project → the private project — only a request with the token of the server can read it.
- **F2** `test/e2e.mjs` › initialize → the MCP server of GitLab answers with its name and version.
- **F2** `test/e2e.mjs` › tools/list → the tools of GitLab, `get_project` among them.
- **F2** `test/e2e.mjs` › tools/list with toolset ci → the header `X-Gitlab-Enabled-Mcp-Server-Toolsets` reaches GitLab: the list is shorter and lacks `get_project`.
- **F2** `test/e2e.mjs` › tools/list with the tool name prefix gitlab_ → the header `X-Gitlab-Mcp-Server-Tool-Name-Prefix` reaches GitLab: `gitlab_get_project` is listed.
- **F2** `test/e2e.mjs` › tools/call get_project on a project that does not exist → the error result of GitLab.
- **F2** `test/e2e.mjs` › GET → the 405 of GitLab, which offers no event stream, reaches the client.
- **F3** `test/e2e.mjs` › every call above uses the streamable HTTP transport at `/` on port 4000, with the MCP client of the official SDK.
- **F4** `test/e2e.mjs` › MCP_AUTH_TOKEN_FILE — no token → 401 `unauthorized` of mcp-gitlab, wrong token → 401, token in the query → 200 of GitLab, token in the header → tools/list of GitLab.
- **F5** `test/e2e.mjs` › no GitLab token → 401 of GitLab without the `WWW-Authenticate` challenge; legacy token with scope `api` → 403 of GitLab, with the body `{"message":"403 Forbidden"}` of GitLab 19.5.3 or the `insufficient_scope` its documentation names.
- **F7** `test/e2e.mjs` › /healthz → `ready` with URL and token, `degraded` without token.
- **F11** `test/docker-compose.yml` — the test client waits for the HEALTHCHECK of the image; the compose file sets none of its own for mcp-gitlab.

## Unit

`npm run test:unit` type-checks the sources and runs `src/*.test.ts` with the Node.js test runner. The forwarding tests run the server against a local HTTP server in the place of GitLab, which records what reaches it.

- **F1** `src/server.test.ts` › POST reaches exactly the endpoint with the GitLab token, the MCP headers and the body; the token of the sandbox and other headers stay behind.
- **F1** `src/config.test.ts` › reads the GitLab token from GITLAB_TOKEN_FILE without the line break at the end; a GitLab token in the environment is not read.
- **F1, F7** `src/token-file.test.ts` › loadTokenFile — the token from the file, the line breaks at its end removed, an unset variable off; a missing file, a directory, an unreadable file, an empty file, and a line break (`\n`, `\r`) or another control character (tab, DEL) inside the token each refused with the variable and the path and without the token.
- **F7** `src/config.test.ts` › a line break inside the token in GITLAB_TOKEN_FILE stops the start.
- **F4, F7** `src/token-file.test.ts` › loadToken — a line break or another control character inside `MCP_AUTH_TOKEN` or inside the file `MCP_AUTH_TOKEN_FILE` names stops the start, with the variable and, for a file, the path in the message.
- **F2** `src/server.test.ts` › the toolset, tool and prefix headers reach GitLab; GET and DELETE pass with their method and without a body; an event stream of GitLab reaches the client piece by piece.
- **F4** `src/config.test.ts` › MCP_AUTH_TOKEN or MCP_AUTH_TOKEN_FILE sets the shared token, both together stop the start.
- **F4** `src/token-file.test.ts` › loadToken — the variable alone, the file alone, neither, both set refused without the token.
- **F4** `src/server.test.ts` › sameToken; a missing, wrong, shortened or unprefixed MCP token is 401 before any other check; an accepted token in the header or the query reaches the next check.
- **F5** `src/server.test.ts` › without a GitLab token the request reaches GitLab without Authorization, and the OAuth challenge stays on the server; a redirect of GitLab is passed back without its target and not followed.
- **F6** `src/server.test.ts` › redact; an unknown path is 404, a method outside the transport 405 with `Allow`; 503 while GITLAB_URL is not set; an unreachable GitLab is 502 with the address and the cause and without the token; GitLab that answers too late is 502 with the time limit, and GitLab sees the request end; the path and the query of the request never reach GitLab.
- **F7** `src/server.test.ts` › healthBody — ready with URL and token, degraded naming what is missing; /healthz answers without the MCP token.
- **F7** `src/config.test.ts` › defaults, empty values count as unset, a missing or empty token file stops the start and names the variable and the file.
- **F8** `src/config.test.ts` › GITLAB_URL becomes `<GITLAB_URL>/api/v4/mcp` with its sub path; an address that is no http or https address, or carries a query or credentials, stops the start without printing the credentials; a port or a time limit out of range is refused and names the variable.

## Dependency Audit

`npm run test:audit` runs `npm audit --audit-level=low --workspaces=false` over the `package-lock.json` of this project and fails on every known vulnerability; `--workspaces=false` keeps npm from auditing the lockfile of the monorepo that lists this project among its workspaces. The image ships no dependency of npm, so the audit covers what the build and the tests install.

## Compose Contract

- **F13** `tests/compose-contract.sh` › docker-compose_ports_bind_address, readme_example_ports_bind_address, selftest_fixed_address_detected — every port published in `docker-compose.yml` and in the YAML examples of the README starts with `${BIND_ADDRESS:+${BIND_ADDRESS:-}:}`, and an entry without it or with a fixed default address is detected.
- **F13** `tests/compose-contract.sh` › docker-compose_rendered_every_address, docker-compose_renders_without_warning, docker-compose_rendered_bind_address — `docker compose config` renders without a warning, without a host address while `BIND_ADDRESS` is unset or empty, and with exactly the address `BIND_ADDRESS` names when it is set.

## Image Contract

`npm run test:image` uses `tests/with-image.sh` to build the checkout's Dockerfile under `mwaeckerlin/mcp-gitlab:check-<checkout hash>`, run `tests/image-contract.sh` on that tag and remove it. The wrapper holds `build/image-check.lock` throughout. A failed build runs no check; failed removal fails a successful check and preserves an earlier failure's exit status. Every container runs without a network. `npm run build` retains its publication tag.

- **F4** `tests/image-contract.sh` › auth_token_and_auth_token_file — `MCP_AUTH_TOKEN` and `MCP_AUTH_TOKEN_FILE` together stop the start, and the message does not print the token.
- **F7** `tests/image-contract.sh` › token_file_missing, token_file_empty, token_file_directory, token_file_line_break — the image refuses to start, within 30s and with a status other than 0, when the file `GITLAB_TOKEN_FILE` names does not exist, is empty, is a directory, or holds a line break inside the token, a file that `docker cp` copies into the container before the start; each message names the variable and the path, and none prints any part of the token. A server that starts instead fails its check after 30s with «the server started instead of refusing: still running after 30s», and its container is removed.
- **F8** `tests/image-contract.sh` › gitlab_url_malformed_with_userinfo, gitlab_url_with_credentials: an address that does not parse, with user information and query data, and one that parses with credentials stop the start with the name of the variable, and neither the user information nor the query data appears in the output. The unit test in `src/config.test.ts` checks the same for the message.
- **F8** `tests/image-contract.sh` › gitlab_url_invalid, port_invalid — an address without `http://` or `https://` and a port out of range stop the start with the name of the variable.
- **F9** `tests/image-contract.sh` › skill_shipped — `/app/skills/mcp-gitlab/SKILL.md` in the image equals `SKILL.md`.
- **F10** `tests/image-contract.sh` › no sh, no bash, no busybox, no perl, not_root — the image is headless and names an unprivileged user.
- **F10** `tests/image-contract.sh` › build_context_without_tests — the build stage of the server image, built on its own, holds `src/server.ts` and neither `test/`, `tests/`, `.env` nor `test/e2e.env`; `.dockerignore` keeps them out, and `test/Dockerfile.dockerignore` gives the test client `test/e2e.mjs` alone.
- **F11** `tests/image-contract.sh` › healthy_without_gitlab — the image started without `GITLAB_URL`, without a token and without a network turns healthy from its own `HEALTHCHECK`.
- **F11, F8** `tests/image-contract.sh` › healthy_on_another_port, healthy_on_an_ipv6_host: with `MCP_GITLAB_PORT=4100`, and with `MCP_GITLAB_HOST=::1` and `MCP_GITLAB_PORT=4200`, the container turns healthy from its own `HEALTHCHECK` (regression: it asked `127.0.0.1:4000` whatever the server listened on).
- **F11, F8** `tests/image-contract.sh` › healthy_with_a_padded_port_and_host, healthy_with_a_blank_port_and_host: with `MCP_GITLAB_HOST= ::1 ` and `MCP_GITLAB_PORT= 4300 ` (spaces around the values), and with both set to spaces only, the container turns healthy; the check takes host and port through `effectiveListenAddress` of `src/config.ts`, the function the server uses (regression: the check read the port without the trim and the blank rule of the server).
- **F11, F8** `src/health.test.ts` › healthUrl: the defaults, a port with spaces or blank, a blank, padded or wildcard host, an IPv6 host in brackets, and a port out of range, each as the server reads it.

## Workflow Contract

- **F12** `tests/workflow-contract.sh` of `mwaeckerlin/scratch` — the reusable workflow selects exactly the images a repository publishes; this repository calls it from `.github/workflows/docker.yml`.
