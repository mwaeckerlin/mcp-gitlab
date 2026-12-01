import assert from "node:assert/strict";
import test from "node:test";
import { healthUrl } from "./health.js";

test("healthUrl: the defaults ask the loopback address on port 4000", () => {
  assert.equal(healthUrl({}), "http://127.0.0.1:4000/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_HOST: "0.0.0.0", MCP_GITLAB_PORT: "4000" }), "http://127.0.0.1:4000/healthz");
});

test("healthUrl: a port with spaces, or only spaces, is read as the server reads it", () => {
  assert.equal(healthUrl({ MCP_GITLAB_PORT: " 4100 " }), "http://127.0.0.1:4100/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_PORT: "   " }), "http://127.0.0.1:4000/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_PORT: "" }), "http://127.0.0.1:4000/healthz");
});

test("healthUrl: a blank or padded host is read as the server reads it", () => {
  assert.equal(healthUrl({ MCP_GITLAB_HOST: "   " }), "http://127.0.0.1:4000/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_HOST: " ::1 ", MCP_GITLAB_PORT: " 4200" }), "http://[::1]:4200/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_HOST: "::" }), "http://[::1]:4000/healthz");
  assert.equal(healthUrl({ MCP_GITLAB_HOST: "gitlab-mcp.example.org" }), "http://gitlab-mcp.example.org:4000/healthz");
});

test("healthUrl: a port the server refuses is refused", () => {
  assert.throws(() => healthUrl({ MCP_GITLAB_PORT: "70000" }), /MCP_GITLAB_PORT must be an integer between 1 and 65535/);
});
