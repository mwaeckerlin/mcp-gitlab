/**
 * End-to-end test of mwaeckerlin/mcp-gitlab against a real GitLab CE.
 *
 * The client stands where the sandbox stands: it holds no GitLab token and
 * reaches only the mcp-gitlab servers. Through the server with the
 * fine-grained token it lists the tools of GitLab and reads the private project
 * that setup.rb created; through the server without a token and the server with
 * a legacy token it receives the refusal of GitLab; the server with
 * MCP_AUTH_TOKEN_FILE refuses a request without that token itself.
 * Exits with code 0 on success, 1 on failure.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const env = (name) => {
  const value = process.env[name];
  if (!value) {
    console.error(`FAIL  ${name} must be set — run via: npm run test:e2e`);
    process.exit(1);
  }
  return value;
};

const MCP_URL = env("MCP_GITLAB_URL");
const LEGACY_URL = env("MCP_GITLAB_LEGACY_URL");
const NO_TOKEN_URL = env("MCP_GITLAB_NO_TOKEN_URL");
const AUTH_URL = env("MCP_GITLAB_AUTH_URL");
const MCP_AUTH_TOKEN = env("MCP_AUTH_TOKEN");
const PROJECT = env("GITLAB_PROJECT");

// every request has this bound; the slowest answer of GitLab measured against
// the test stack is noted in TESTS.md
const REQUEST_TIMEOUT_MS = 60_000;

let passed = 0;
let failed = 0;
const check = (condition, name, detail = "") => {
  if (condition) {
    console.log(`PASS  ${name}`);
    passed++;
  } else {
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
};

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-gitlab-e2e", version: "1.0.0" } }
});

function postInitialize(url, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: INITIALIZE,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
}

async function connect(url, headers = {}) {
  const client = new Client({ name: "mcp-gitlab-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }), { timeout: REQUEST_TIMEOUT_MS });
  return client;
}

async function toolNames(url, headers = {}) {
  const client = await connect(url, headers);
  try {
    return (await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS })).tools.map((t) => t.name);
  } finally {
    await client.close().catch(() => {});
  }
}

async function health(url) {
  const r = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return r.json();
}

const text = (result) => result.content?.find((c) => c.type === "text")?.text ?? "";

async function step(name, work) {
  try {
    await work();
  } catch (e) {
    check(false, `${name} → unexpected exception`, e.stack ?? e.message);
  }
}

async function main() {
  console.log("=== MCP GitLab — end to end against GitLab CE ===");

  // the client holds no GitLab token and has no route to GitLab: only the servers do
  check(!Object.keys(process.env).some((name) => name.startsWith("GITLAB_TOKEN")), "test client → holds no GitLab token");
  const direct = await fetch("http://gitlab/api/v4/version", { signal: AbortSignal.timeout(10_000) }).then(
    () => "reached",
    (error) => error.cause?.code ?? error.name
  );
  check(direct !== "reached", "test client → has no route to GitLab", direct);

  await step("healthz", async () => {
    const ready = await health(MCP_URL);
    check(ready.status === "ready" && ready.gitlabTokenConfigured === true, "/healthz → ready with GITLAB_URL and GITLAB_TOKEN_FILE", JSON.stringify(ready));
    const degraded = await health(NO_TOKEN_URL);
    check(degraded.status === "degraded" && degraded.gitlabTokenConfigured === false, "/healthz → degraded without GITLAB_TOKEN_FILE", JSON.stringify(degraded));
  });

  // each step connects on its own, so a refused initialize fails under the name of the step
  await step("initialize → the MCP server of GitLab answers", async () => {
    const client = await connect(MCP_URL);
    try {
      const server = client.getServerVersion();
      check(Boolean(server?.name) && Boolean(server?.version), `initialize → the MCP server of GitLab answers: ${server?.name} ${server?.version}`, JSON.stringify(server));
    } finally {
      await client.close().catch(() => {});
    }
  });

  let all = [];
  await step("tools/list → the tools of GitLab", async () => {
    all = await toolNames(MCP_URL);
    check(all.includes("get_project"), `tools/list → the tools of GitLab, ${all.length} with get_project among them`, all.join(", "));
    console.log(`      tools: ${all.join(", ")}`);
  });

  await step("tools/call get_project → the private project", async () => {
    const client = await connect(MCP_URL);
    try {
      const result = await client.callTool({ name: "get_project", arguments: { project_id: PROJECT } }, undefined, { timeout: REQUEST_TIMEOUT_MS });
      let project = {};
      try {
        project = JSON.parse(text(result));
      } catch {
        project = {};
      }
      check(!result.isError && project.path_with_namespace === PROJECT && project.visibility === "private", `tools/call get_project → the private project ${project.path_with_namespace}`, text(result).slice(0, 400));

      const missing = await client.callTool({ name: "get_project", arguments: { project_id: "mcp-tester/does-not-exist" } }, undefined, { timeout: REQUEST_TIMEOUT_MS });
      check(missing.isError === true, "tools/call get_project on a project that does not exist → the error result of GitLab", JSON.stringify(missing).slice(0, 400));
    } finally {
      await client.close().catch(() => {});
    }
  });

  await step("tools/list with toolset ci", async () => {
    const ci = await toolNames(MCP_URL, { "X-Gitlab-Enabled-Mcp-Server-Toolsets": "ci" });
    check(ci.length > 0 && !ci.includes("get_project") && ci.length < all.length, `tools/list with toolset ci → ${ci.length} tools, the toolset header reaches GitLab`, ci.join(", "));
  });

  await step("tools/list with the tool name prefix gitlab_", async () => {
    const prefixed = await toolNames(MCP_URL, { "X-Gitlab-Mcp-Server-Tool-Name-Prefix": "gitlab_" });
    check(prefixed.includes("gitlab_get_project"), "tools/list with the tool name prefix gitlab_ → gitlab_get_project, the prefix header reaches GitLab", prefixed.join(", "));
  });

  await step("GET", async () => {
    const get = await fetch(MCP_URL, { headers: { Accept: "text/event-stream" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    check(get.status === 405, "GET → 405 of GitLab, which offers no event stream", `got ${get.status}`);
  });

  await step("no token", async () => {
    const r = await postInitialize(NO_TOKEN_URL);
    const body = await r.text();
    check(r.status === 401, "no GitLab token → 401 of GitLab", `got ${r.status} ${body}`);
    check(r.headers.get("www-authenticate") === null, "no GitLab token → the OAuth challenge of GitLab does not reach the client", r.headers.get("www-authenticate") ?? "");
  });

  await step("legacy token", async () => {
    const r = await postInitialize(LEGACY_URL);
    const body = await r.text();
    // GitLab 19.5.3 answers {"message":"403 Forbidden"}; its documentation names insufficient_scope
    check(r.status === 403 && /403 Forbidden|insufficient_scope/.test(body), "legacy token with scope api → 403 of GitLab", `got ${r.status} ${body}`);
  });

  await step("MCP_AUTH_TOKEN_FILE", async () => {
    const without = await postInitialize(AUTH_URL);
    const withoutBody = await without.json().catch(() => ({}));
    check(without.status === 401 && withoutBody.error === "unauthorized", "MCP_AUTH_TOKEN_FILE, no token → 401 of mcp-gitlab", `got ${without.status} ${JSON.stringify(withoutBody)}`);
    const wrong = await postInitialize(AUTH_URL, { Authorization: `Bearer ${MCP_AUTH_TOKEN}x` });
    check(wrong.status === 401, "MCP_AUTH_TOKEN_FILE, wrong token → 401 of mcp-gitlab", `got ${wrong.status}`);
    const byQuery = await postInitialize(`${AUTH_URL}/?token=${encodeURIComponent(MCP_AUTH_TOKEN)}`);
    check(byQuery.status === 200, "MCP_AUTH_TOKEN_FILE, token in the query → 200 of GitLab", `got ${byQuery.status} ${await byQuery.text()}`);
    const names = await toolNames(AUTH_URL, { Authorization: `Bearer ${MCP_AUTH_TOKEN}` });
    check(names.includes("get_project"), "MCP_AUTH_TOKEN_FILE, token in the header → tools/list of GitLab", names.join(", "));
  });

  console.log(`\n==> ${passed} passed, ${failed} failed`);
  process.exit(failed || passed === 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(`FAIL  fatal: ${e.stack ?? e.message}`);
  process.exit(1);
});
