// Runs in a container beside the server under test, which shares its network (tests/image-contract.sh,
// _private_ca): an HTTPS server of a test CA answers as GitLab at https://localhost:8443, the probe sends
// the MCP server a request, which it forwards to that address, and prints what comes back.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";

const MARKER = "private-ca-marker";

const gitlab = createServer(
  { key: readFileSync("/tmp/probe/localhost.key"), cert: readFileSync("/tmp/probe/localhost.pem") },
  (request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { marker: MARKER } }));
  }
);
await new Promise((resolve) => gitlab.listen(8443, "127.0.0.1", resolve));

// the server under test starts beside this probe: wait until it answers
let ready = false;
for (let attempt = 0; attempt < 1200 && !ready; attempt++) {
  ready = await fetch("http://127.0.0.1:4000/healthz").then((response) => response.ok, () => false);
  if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
}
if (!ready) {
  console.log("the MCP server did not answer on port 4000");
  process.exit(1);
}

const response = await fetch("http://127.0.0.1:4000/", {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
});
console.log(`status ${response.status}: ${await response.text()}`);
gitlab.close();
process.exit(0);
