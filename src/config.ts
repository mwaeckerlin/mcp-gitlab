import { loadToken, loadTokenFile, type ReadTextFile } from "./token-file.js";

export interface ServerConfig {
  /** `<GITLAB_URL>/api/v4/mcp`, or undefined while `GITLAB_URL` is empty */
  mcpEndpoint?: URL;
  gitlabToken?: string;
  mcpAuthToken?: string;
  timeoutMs: number;
  host: string;
  port: number;
}

function parseInteger(variable: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  const text = raw?.trim() || String(fallback);
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${variable} must be an integer between ${min} and ${max}, got «${text}»`);
  }
  return value;
}

/** `<GITLAB_URL>/api/v4/mcp`; the path of `GITLAB_URL` stays, so GitLab may live under a sub path */
function mcpEndpointOf(raw: string | undefined): URL | undefined {
  const gitlabUrl = raw?.trim().replace(/\/+$/, "");
  if (!gitlabUrl) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(gitlabUrl);
  } catch {
    // the value is never part of a message: it can carry credentials
    throw new Error("GITLAB_URL must be an http or https address such as https://gitlab.example.com, the value is not a valid URL");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.search || url.hash || url.username || url.password) {
    throw new Error("GITLAB_URL must be an http or https address without query, fragment or credentials");
  }
  return new URL(`${url.origin}${url.pathname.replace(/\/+$/, "")}/api/v4/mcp`);
}

/** the host and port the server listens on; the server and its health check read them through this one rule */
export function effectiveListenAddress(env: NodeJS.ProcessEnv = process.env): { host: string; port: number } {
  return {
    host: env.MCP_GITLAB_HOST?.trim() || "0.0.0.0",
    port: parseInteger("MCP_GITLAB_PORT", env.MCP_GITLAB_PORT, 4000, 1, 65535)
  };
}

export function loadServerConfigFromEnv(env: NodeJS.ProcessEnv = process.env, readFile?: ReadTextFile): ServerConfig {
  return {
    mcpEndpoint: mcpEndpointOf(env.GITLAB_URL),
    gitlabToken: loadTokenFile(env, "GITLAB_TOKEN_FILE", readFile),
    mcpAuthToken: loadToken(env, "MCP_AUTH_TOKEN", "MCP_AUTH_TOKEN_FILE", readFile),
    timeoutMs: parseInteger("GITLAB_TIMEOUT", env.GITLAB_TIMEOUT, 120, 1, 86400) * 1000,
    ...effectiveListenAddress(env)
  };
}
