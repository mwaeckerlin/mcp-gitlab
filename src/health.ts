import { effectiveListenAddress } from "./config.js";

/** the address the health check asks: where the server listens, a wildcard host as its loopback address */
export function healthUrl(env: NodeJS.ProcessEnv = process.env): string {
  const { host, port } = effectiveListenAddress(env);
  const target = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${target}:${port}/healthz`;
}
