// the image is a single executable: `mcp-gitlab` starts the server, `mcp-gitlab --health` asks it;
// each branch loads only what it needs, so a health check does not load the server
const argument = process.argv[2];

if (argument === "--health") {
  const { runHealthCheck } = await import("./healthcheck.js");
  process.exit(await runHealthCheck());
} else if (argument !== undefined) {
  console.error(`Unknown argument ${argument}; the only argument is --health`);
  process.exit(2);
} else {
  const { main } = await import("./server.js");
  await main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start server: ${message}`);
    process.exit(1);
  });
}
