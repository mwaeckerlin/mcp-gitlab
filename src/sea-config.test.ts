import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TOKEN_FILE_DIRECTORY } from "./token-file.js";

const config = JSON.parse(readFileSync(new URL("../sea/config.json", import.meta.url), "utf8")) as {
  main: string;
  mainFormat: string;
  execArgv: string[];
  execArgvExtension: string;
};

test("sea-config: the executable runs under the permission model with exactly its accesses", () => {
  assert.deepEqual(config.execArgv, [
    "--permission",
    "--allow-net",
    `--allow-fs-read=${TOKEN_FILE_DIRECTORY}`,
    "--use-bundled-ca",
    "--disable-warning=ExperimentalWarning"
  ]);
});

test("sea-config: execArgvExtension is none", () => {
  assert.equal(config.execArgvExtension, "none");
});

test("sea-config: the bundle is an ES module", () => {
  assert.equal(config.mainFormat, "module");
  assert.match(config.main, /\.mjs$/);
});
