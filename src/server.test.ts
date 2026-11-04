import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import test from "node:test";
import type { ServerConfig } from "./config.js";
import { createGitLabMcpServer, healthBody, redact, sameToken } from "./server.js";

const BASE: ServerConfig = { timeoutMs: 2000, host: "127.0.0.1", port: 0 };

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function withServer(config: ServerConfig, run: (url: string) => Promise<void>): Promise<void> {
  const server = createGitLabMcpServer(config);
  const url = await listen(server);
  try {
    await run(url);
  } finally {
    await close(server);
  }
}

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** a stand-in for the GitLab endpoint: records what reaches it and answers as told */
async function withUpstream(
  answer: (seen: Seen, response: import("node:http").ServerResponse) => void,
  run: (endpoint: URL, seen: Seen[]) => Promise<void>,
  onConnection?: (socket: Socket) => void
): Promise<void> {
  const seen: Seen[] = [];
  const upstream = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const entry = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(entry);
      answer(entry, response);
    });
  });
  if (onConnection) upstream.on("connection", onConnection);
  const url = await listen(upstream);
  try {
    await run(new URL(`${url}/gitlab/api/v4/mcp`), seen);
  } finally {
    await close(upstream);
  }
}

const INITIALIZE = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "unit", version: "1" } } });
const post = (url: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: INITIALIZE });

test("sameToken: accepts the configured token and rejects a different, shorter, longer or missing one", () => {
  assert.equal(sameToken("secret-token", "secret-token"), true);
  assert.equal(sameToken("secret-tokem", "secret-token"), false);
  assert.equal(sameToken("secret-toke", "secret-token"), false);
  assert.equal(sameToken("secret-token!", "secret-token"), false);
  assert.equal(sameToken(undefined, "secret-token"), false);
});

test("redact: removes the GitLab token and the MCP token from a message", () => {
  assert.equal(redact("a glpat-xyz b mcp-abc c glpat-xyz", { gitlabToken: "glpat-xyz", mcpAuthToken: "mcp-abc" }), "a [REDACTED] b [REDACTED] c [REDACTED]");
  assert.equal(redact("nothing", {}), "nothing");
});

test("healthBody: ready with URL and token, degraded naming what is missing otherwise", () => {
  assert.deepEqual(healthBody({ ...BASE, mcpEndpoint: new URL("http://gitlab/api/v4/mcp"), gitlabToken: "t" }), {
    ok: true,
    status: "ready",
    gitlabUrlConfigured: true,
    gitlabTokenConfigured: true
  });
  const noToken = healthBody({ ...BASE, mcpEndpoint: new URL("http://gitlab/api/v4/mcp") });
  assert.equal(noToken.status, "degraded");
  assert.equal(noToken.gitlabTokenConfigured, false);
  assert.match(String(noToken.message), /^GITLAB_TOKEN_FILE not set/);
  const noUrl = healthBody({ ...BASE, gitlabToken: "t" });
  assert.match(String(noUrl.message), /^GITLAB_URL not set/);
  assert.match(String(healthBody(BASE).message), /^GITLAB_URL and GITLAB_TOKEN_FILE not set/);
});

test("HTTP handling before GitLab is asked: /healthz answers without the MCP token", async () => {
  await withServer({ ...BASE, mcpAuthToken: "mcp-token" }, async (url) => {
    const r = await fetch(`${url}/healthz`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, "degraded");
  });
});

test("HTTP handling before GitLab is asked: refuses a missing, wrong or shortened MCP token with 401, before any other check", async () => {
  await withServer({ ...BASE, mcpAuthToken: "mcp-token" }, async (url) => {
    for (const headers of [{}, { Authorization: "Bearer mcp-tokenx" }, { Authorization: "Bearer mcp-toke" }, { Authorization: "mcp-token" }]) {
      const r = await post(url, headers);
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.deepEqual(await r.json(), { error: "unauthorized", message: "Valid MCP_AUTH_TOKEN required" });
    }
    assert.equal((await post(`${url}/other`)).status, 401);
  });
});

test("HTTP handling before GitLab is asked: an accepted MCP token in the header or the query reaches the next check: 503 while GITLAB_URL is not set", async () => {
  await withServer({ ...BASE, mcpAuthToken: "mcp-token" }, async (url) => {
    const header = await post(url, { Authorization: "Bearer mcp-token" });
    assert.equal(header.status, 503);
    assert.equal((await header.json()).error, "gitlab_not_configured");
    assert.equal((await post(`${url}/?token=mcp-token`)).status, 503);
  });
});

test("HTTP handling before GitLab is asked: an unknown path is 404, a method outside the transport 405 with the allowed methods", async () => {
  await withServer(BASE, async (url) => {
    assert.equal((await post(`${url}/api/v4/projects`)).status, 404);
    const put = await fetch(url, { method: "PUT", body: "{}" });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get("allow"), "GET, POST, DELETE");
  });
});

test("HTTP handling before GitLab is asked: an unreachable GitLab is 502 with the address and the cause, without the token", async () => {
  await withServer({ ...BASE, mcpEndpoint: new URL("http://127.0.0.1:1/api/v4/mcp"), gitlabToken: "glpat-secret" }, async (url) => {
    const r = await post(url);
    assert.equal(r.status, 502);
    const body = await r.json();
    assert.equal(body.error, "gitlab_unreachable");
    assert.match(body.message, /^GitLab at http:\/\/127\.0\.0\.1:1 did not answer: .+/);
    assert.doesNotMatch(body.message, /glpat-secret/);
  });
});

test("forwarding to the GitLab endpoint: POST reaches exactly the endpoint with the GitLab token, the MCP headers and the body; the token of the sandbox and other headers stay behind", async () => {
  await withUpstream(
    (_seen, response) => {
      response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s-1", "Set-Cookie": "a=b", "X-Internal": "x" });
      response.end('{"jsonrpc":"2.0","id":1,"result":{}}');
    },
    async (endpoint, seen) => {
      await withServer({ ...BASE, mcpEndpoint: endpoint, gitlabToken: "glpat-server", mcpAuthToken: "mcp-token" }, async (url) => {
        const r = await post(`${url}/?token=mcp-token&x=1`, {
          "Mcp-Protocol-Version": "2025-06-18",
          "Mcp-Session-Id": "s-1",
          "X-Gitlab-Enabled-Mcp-Server-Toolsets": "ci",
          "X-Gitlab-Enabled-Mcp-Server-Tools": "get_pipeline",
          "X-Gitlab-Mcp-Server-Tool-Name-Prefix": "gitlab_",
          Cookie: "session=sandbox",
          "Private-Token": "glpat-sandbox",
          "X-Forwarded-For": "10.0.0.1"
        });
        assert.equal(r.status, 200);
        assert.equal(await r.text(), '{"jsonrpc":"2.0","id":1,"result":{}}');
        assert.equal(r.headers.get("content-type"), "application/json");
        assert.equal(r.headers.get("mcp-session-id"), "s-1");
        assert.equal(r.headers.get("set-cookie"), null);
        assert.equal(r.headers.get("x-internal"), null);
      });
      assert.equal(seen.length, 1);
      const [request] = seen;
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/gitlab/api/v4/mcp");
      assert.equal(request.body, INITIALIZE);
      assert.equal(request.headers.authorization, "Bearer glpat-server");
      assert.equal(request.headers["mcp-protocol-version"], "2025-06-18");
      assert.equal(request.headers["mcp-session-id"], "s-1");
      assert.equal(request.headers["x-gitlab-enabled-mcp-server-toolsets"], "ci");
      assert.equal(request.headers["x-gitlab-enabled-mcp-server-tools"], "get_pipeline");
      assert.equal(request.headers["x-gitlab-mcp-server-tool-name-prefix"], "gitlab_");
      assert.equal(request.headers["content-type"], "application/json");
      assert.equal(request.headers.accept, "application/json, text/event-stream");
      for (const name of ["cookie", "private-token", "x-forwarded-for"]) {
        assert.equal(request.headers[name], undefined, name);
      }
    }
  );
});

test("forwarding to the GitLab endpoint: without a GitLab token the request reaches GitLab without Authorization, and the OAuth challenge of GitLab stays on the server", async () => {
  await withUpstream(
    (_seen, response) => {
      response.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="gitlab", resource_metadata="http://gitlab/.well-known/oauth-protected-resource"' });
      response.end('{"error":"invalid_token"}');
    },
    async (endpoint, seen) => {
      await withServer({ ...BASE, mcpEndpoint: endpoint }, async (url) => {
        const r = await post(url, { Authorization: "Bearer from-the-sandbox" });
        assert.equal(r.status, 401);
        assert.equal(await r.text(), '{"error":"invalid_token"}');
        assert.equal(r.headers.get("www-authenticate"), null);
      });
      assert.equal(seen[0].headers.authorization, undefined);
    }
  );
});

test("forwarding to the GitLab endpoint: GET and DELETE pass with their method and without a body; the status of GitLab comes back", async () => {
  await withUpstream(
    (seen, response) => {
      response.writeHead(seen.method === "GET" ? 405 : 204, seen.method === "GET" ? { Allow: "POST" } : {});
      response.end();
    },
    async (endpoint, seen) => {
      await withServer({ ...BASE, mcpEndpoint: endpoint, gitlabToken: "glpat-server" }, async (url) => {
        assert.equal((await fetch(url, { headers: { Accept: "text/event-stream" } })).status, 405);
        assert.equal((await fetch(url, { method: "DELETE" })).status, 204);
      });
      assert.deepEqual(seen.map((s) => [s.method, s.body, s.headers.authorization]), [
        ["GET", "", "Bearer glpat-server"],
        ["DELETE", "", "Bearer glpat-server"]
      ]);
    }
  );
});

test("forwarding to the GitLab endpoint: an event stream of GitLab reaches the client piece by piece", async () => {
  await withUpstream(
    (_seen, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write('data: {"part":1}\n\n');
      setTimeout(() => response.end('data: {"part":2}\n\n'), 200);
    },
    async (endpoint) => {
      await withServer({ ...BASE, mcpEndpoint: endpoint, gitlabToken: "glpat-server" }, async (url) => {
        const r = await post(url);
        assert.equal(r.headers.get("content-type"), "text/event-stream");
        assert.equal(r.headers.get("cache-control"), "no-cache");
        const reader = r.body!.getReader();
        const firstPart = new TextDecoder().decode((await reader.read()).value);
        assert.equal(firstPart, 'data: {"part":1}\n\n');
        let rest = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value);
        assert.equal(rest, 'data: {"part":2}\n\n');
      });
    }
  );
});

test("forwarding to the GitLab endpoint: GitLab that answers too late is 502 with the time limit, and GitLab sees the request end", async () => {
  let connectionClosed: Promise<void> | undefined;
  await withUpstream(
    () => {
      // GitLab never answers
    },
    async (endpoint) => {
      await withServer({ ...BASE, timeoutMs: 300, mcpEndpoint: endpoint, gitlabToken: "glpat-server" }, async (url) => {
        const r = await post(url);
        assert.equal(r.status, 502);
        const body = await r.json();
        assert.equal(body.error, "gitlab_unreachable");
        assert.match(body.message, /did not answer: no answer within 0\.3s$/);
        assert.doesNotMatch(body.message, /glpat-server/);
        assert.ok(connectionClosed, "the request never reached GitLab");
        // the end of the connection is an event; 2s bound it, so a server that keeps it open fails here
        await Promise.race([
          connectionClosed,
          new Promise((_, reject) => setTimeout(() => reject(new Error("GitLab still holds the connection 2s after the 502")), 2000).unref())
        ]);
      });
    },
    (socket) => {
      connectionClosed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    }
  );
});

test("forwarding to the GitLab endpoint: a redirect of GitLab is passed back and not followed with the token", async () => {
  await withUpstream(
    (_seen, response) => {
      response.writeHead(302, { Location: "http://elsewhere.invalid/" });
      response.end();
    },
    async (endpoint, seen) => {
      await withServer({ ...BASE, mcpEndpoint: endpoint, gitlabToken: "glpat-server" }, async (url) => {
        const r = await post(url, {});
        assert.equal(r.status, 302);
        assert.equal(r.headers.get("location"), null);
      });
      assert.equal(seen.length, 1);
    }
  );
});
