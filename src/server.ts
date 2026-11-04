import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { loadServerConfigFromEnv, type ServerConfig } from "./config.js";

/** request headers of the MCP HTTP transport that reach GitLab; every other header stays here */
export const FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "x-gitlab-enabled-mcp-server-toolsets",
  "x-gitlab-enabled-mcp-server-tools",
  "x-gitlab-mcp-server-tool-name-prefix"
] as const;
/** response headers of GitLab that reach the client */
export const FORWARDED_RESPONSE_HEADERS = ["content-type", "mcp-session-id", "cache-control"] as const;
const FORWARDED_METHODS = new Set(["GET", "POST", "DELETE"]);

/**
 * Compares a presented token with the configured one in constant time: a
 * comparison that stops at the first differing character tells an attacker
 * through the response time how much of a guess is right.
 */
export function sameToken(provided: string | undefined, expected: string): boolean {
  const given = Buffer.from(provided ?? "");
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** removes every configured token from a text that leaves the server */
export function redact(text: string, config: Pick<ServerConfig, "gitlabToken" | "mcpAuthToken">): string {
  let result = text;
  for (const secret of [config.gitlabToken, config.mcpAuthToken]) {
    if (secret) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}

function respondJson(response: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function presentedToken(request: IncomingMessage, requestUrl: URL): string | undefined {
  const header = request.headers["authorization"];
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    return header.slice(7);
  }
  return requestUrl.searchParams.get("token") ?? undefined;
}

export function healthBody(config: ServerConfig): Record<string, unknown> {
  const gitlabUrlConfigured = config.mcpEndpoint !== undefined;
  const gitlabTokenConfigured = config.gitlabToken !== undefined;
  if (gitlabUrlConfigured && gitlabTokenConfigured) {
    return { ok: true, status: "ready", gitlabUrlConfigured, gitlabTokenConfigured };
  }
  const missing = [gitlabUrlConfigured ? undefined : "GITLAB_URL", gitlabTokenConfigured ? undefined : "GITLAB_TOKEN_FILE"].filter(Boolean);
  return {
    ok: true,
    status: "degraded",
    gitlabUrlConfigured,
    gitlabTokenConfigured,
    message: `${missing.join(" and ")} not set: ${gitlabUrlConfigured ? "GitLab refuses every MCP request without a token" : "no GitLab to forward to"}`
  };
}

async function forward(request: IncomingMessage, response: ServerResponse, config: ServerConfig, endpoint: URL): Promise<void> {
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers[name];
    if (typeof value === "string") {
      headers.set(name, value);
    }
  }
  if (config.gitlabToken) {
    headers.set("authorization", `Bearer ${config.gitlabToken}`);
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error(`no answer within ${config.timeoutMs / 1000}s`)), config.timeoutMs);
  response.on("close", () => abort.abort(new Error("client closed the connection")));

  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
      method: request.method,
      headers,
      body: request.method === "POST" ? (Readable.toWeb(request) as ReadableStream<Uint8Array>) : undefined,
      duplex: "half",
      signal: abort.signal,
      redirect: "manual"
    } as RequestInit);
  } catch (error: unknown) {
    clearTimeout(timer);
    const cause = abort.signal.aborted ? abort.signal.reason : error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const reason = cause instanceof Error ? cause.message : String(cause);
    respondJson(response, 502, {
      error: "gitlab_unreachable",
      message: redact(`GitLab at ${endpoint.origin} did not answer: ${reason}`, config)
    });
    return;
  }
  clearTimeout(timer);

  const responseHeaders: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) {
      responseHeaders[name] = value;
    }
  }
  response.writeHead(upstream.status, responseHeaders);
  if (!upstream.body) {
    response.end();
    return;
  }
  Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream<Uint8Array>)
    .on("error", () => response.destroy())
    .pipe(response);
}

export async function handleRequest(request: IncomingMessage, response: ServerResponse, config: ServerConfig): Promise<void> {
  const requestUrl = new URL(request.url ?? "/", "http://localhost");

  if (requestUrl.pathname === "/healthz" && request.method === "GET") {
    respondJson(response, 200, healthBody(config));
    return;
  }

  if (config.mcpAuthToken !== undefined && !sameToken(presentedToken(request, requestUrl), config.mcpAuthToken)) {
    respondJson(response, 401, { error: "unauthorized", message: "Valid MCP_AUTH_TOKEN required" });
    return;
  }

  if (requestUrl.pathname !== "/") {
    respondJson(response, 404, { error: "not_found", message: "Unknown endpoint" });
    return;
  }

  if (!FORWARDED_METHODS.has(request.method ?? "")) {
    response.setHeader("Allow", [...FORWARDED_METHODS].join(", "));
    respondJson(response, 405, { error: "method_not_allowed", message: `${request.method} is not part of the MCP HTTP transport` });
    return;
  }

  if (!config.mcpEndpoint) {
    respondJson(response, 503, { error: "gitlab_not_configured", message: "GITLAB_URL is not set on the MCP server" });
    return;
  }

  await forward(request, response, config, config.mcpEndpoint);
}

export function createGitLabMcpServer(config: ServerConfig): Server {
  return createServer((request, response) => {
    void handleRequest(request, response, config).catch((error: unknown) => {
      const message = redact(error instanceof Error ? error.message : String(error), config);
      console.error(`HTTP request handling failed: ${message}`);
      if (!response.headersSent) {
        respondJson(response, 500, { error: "internal_error", message: "Internal server error" });
      } else {
        response.destroy();
      }
    });
  });
}

export async function main(): Promise<void> {
  const config = loadServerConfigFromEnv();
  const health = healthBody(config);
  if (health.status !== "ready") {
    console.warn(`Warning: ${health.message}`);
  }
  if (config.mcpAuthToken) {
    console.error("MCP authentication enabled");
  }
  const httpServer = createGitLabMcpServer(config);
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.port, config.host, () => resolve());
  });
  console.error(`MCP GitLab listening on http://${config.host}:${config.port}, forwarding to ${config.mcpEndpoint?.href ?? "nothing (GITLAB_URL not set)"}`);
}

const entryPoint = process.argv[1];
const isDirectRun = typeof entryPoint === "string" && pathToFileURL(entryPoint).href === import.meta.url;

if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start server: ${message}`);
    process.exit(1);
  });
}
