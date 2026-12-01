import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { loadServerConfigFromEnv } from "./config.js";

const dir = mkdtempSync(join(tmpdir(), "mcp-gitlab-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function secret(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

test("loadServerConfigFromEnv: defaults: no GitLab, no token, no MCP authentication, 0.0.0.0:4000, 120s", () => {
  const config = loadServerConfigFromEnv({});
  assert.equal(config.mcpEndpoint, undefined);
  assert.equal(config.gitlabToken, undefined);
  assert.equal(config.mcpAuthToken, undefined);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 4000);
  assert.equal(config.timeoutMs, 120_000);
});

test("loadServerConfigFromEnv: empty values count as unset", () => {
  const config = loadServerConfigFromEnv({ GITLAB_URL: " ", GITLAB_TOKEN_FILE: "", MCP_AUTH_TOKEN: " ", MCP_AUTH_TOKEN_FILE: "", MCP_GITLAB_HOST: "", MCP_GITLAB_PORT: "", GITLAB_TIMEOUT: "" });
  assert.equal(config.mcpEndpoint, undefined);
  assert.equal(config.gitlabToken, undefined);
  assert.equal(config.mcpAuthToken, undefined);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 4000);
  assert.equal(config.timeoutMs, 120_000);
});

test("loadServerConfigFromEnv: GITLAB_URL becomes <GITLAB_URL>/api/v4/mcp, with its sub path and without a trailing slash", () => {
  assert.equal(loadServerConfigFromEnv({ GITLAB_URL: "https://gitlab.example.com/" }).mcpEndpoint?.href, "https://gitlab.example.com/api/v4/mcp");
  assert.equal(loadServerConfigFromEnv({ GITLAB_URL: "http://gitlab:8080/sub//" }).mcpEndpoint?.href, "http://gitlab:8080/sub/api/v4/mcp");
});

test("loadServerConfigFromEnv: GITLAB_URL that is no http or https address stops the start and names the variable", () => {
  for (const value of ["gitlab.example.com", "ftp://gitlab.example.com", "https://gitlab.example.com/?x=1", "https://user:pw@gitlab.example.com"]) {
    assert.throws(() => loadServerConfigFromEnv({ GITLAB_URL: value }), /^Error: GITLAB_URL must be an http or https address/, value);
  }
  assert.throws(() => loadServerConfigFromEnv({ GITLAB_URL: "https://user:pw@gitlab.example.com" }), (error: Error) => !error.message.includes("pw"));
});

test("loadServerConfigFromEnv: a malformed GITLAB_URL with user information and query data is not part of the message", () => {
  const value = "http://user:secret-token@[bad/path?key=query-secret";
  assert.throws(() => loadServerConfigFromEnv({ GITLAB_URL: value }), (error: Error) => /^GITLAB_URL must be an http or https address/.test(error.message) && !/secret|user|query|bad/.test(error.message));
});

test("loadServerConfigFromEnv: reads the GitLab token from GITLAB_TOKEN_FILE without the line break at the end", () => {
  assert.equal(loadServerConfigFromEnv({ GITLAB_TOKEN_FILE: secret("gitlab", "glpat-abc\n") }).gitlabToken, "glpat-abc");
});

test("loadServerConfigFromEnv: a line break inside the token in GITLAB_TOKEN_FILE stops the start", () => {
  const path = secret("gitlab-inside", "glpat-first\nglpat-second\n");
  assert.throws(() => loadServerConfigFromEnv({ GITLAB_TOKEN_FILE: path }), { message: `GITLAB_TOKEN_FILE names ${path}, which holds a line break inside the token` });
});

test("loadServerConfigFromEnv: a GitLab token in the environment is not read: the token comes from a file only", () => {
  assert.equal(loadServerConfigFromEnv({ GITLAB_TOKEN: "glpat-in-the-environment" }).gitlabToken, undefined);
});

test("loadServerConfigFromEnv: a missing or empty token file stops the start and names the variable and the file", () => {
  const missing = join(dir, "absent");
  assert.throws(() => loadServerConfigFromEnv({ GITLAB_TOKEN_FILE: missing }), { message: `GITLAB_TOKEN_FILE names ${missing}, which cannot be read: it does not exist` });
  const empty = secret("empty", "\n");
  assert.throws(() => loadServerConfigFromEnv({ GITLAB_TOKEN_FILE: empty }), { message: `GITLAB_TOKEN_FILE names ${empty}, which is empty` });
});

test("loadServerConfigFromEnv: MCP_AUTH_TOKEN or MCP_AUTH_TOKEN_FILE sets the shared token, both together stop the start", () => {
  assert.equal(loadServerConfigFromEnv({ MCP_AUTH_TOKEN: "from-env" }).mcpAuthToken, "from-env");
  assert.equal(loadServerConfigFromEnv({ MCP_AUTH_TOKEN_FILE: secret("auth", "from-file\n") }).mcpAuthToken, "from-file");
  assert.throws(() => loadServerConfigFromEnv({ MCP_AUTH_TOKEN: "from-env", MCP_AUTH_TOKEN_FILE: secret("auth2", "from-file") }), /MCP_AUTH_TOKEN and MCP_AUTH_TOKEN_FILE are both set/);
});

test("loadServerConfigFromEnv: rejects a port or a time limit out of range and names the variable", () => {
  for (const port of ["0", "65536", "abc", "4000.5", "-1", "1e3"]) {
    assert.throws(() => loadServerConfigFromEnv({ MCP_GITLAB_PORT: port }), /^Error: MCP_GITLAB_PORT must be an integer between 1 and 65535/, port);
  }
  for (const timeout of ["0", "-1", "x", "86401"]) {
    assert.throws(() => loadServerConfigFromEnv({ GITLAB_TIMEOUT: timeout }), /^Error: GITLAB_TIMEOUT must be an integer between 1 and 86400/, timeout);
  }
  assert.equal(loadServerConfigFromEnv({ MCP_GITLAB_PORT: "4100" }).port, 4100);
  assert.equal(loadServerConfigFromEnv({ GITLAB_TIMEOUT: "5" }).timeoutMs, 5000);
  assert.equal(loadServerConfigFromEnv({ MCP_GITLAB_HOST: "127.0.0.1" }).host, "127.0.0.1");
});
