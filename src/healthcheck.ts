import { healthUrl } from "./health.js";

/** The HEALTHCHECK of the image: asks /healthz where the server listens, prints the answer and returns the exit status. */
export async function runHealthCheck(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const response = await fetch(healthUrl(env));
    console.log(await response.text());
    return response.ok ? 0 : 1;
  } catch (error) {
    console.log(`not answering: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
