// the HEALTHCHECK of the image: the image has no shell, so Node.js runs this file
import { healthUrl } from "./health.js";

try {
  const response = await fetch(healthUrl());
  console.log(await response.text());
  process.exit(response.ok ? 0 : 1);
} catch (error) {
  console.log(`not answering: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
