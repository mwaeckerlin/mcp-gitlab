// The regression of this project: every test group, each as its own npm
// script, in one run that a failed group does not stop. The journal
// (REGRESSION_JOURNAL, default build/regression.json) records the running group
// before it starts and its result, with the identity of the files it ran on,
// as soon as it ends, so an interrupted run resumes with the group that was cut
// off and keeps every group that passed.
//
// A run first takes the groups that have not passed yet or failed last, then
// the catch-up: the groups that passed on other files than the current ones.
// A group that passed on the current files does not run again. The files are
// approved once every group has passed on them.
//
// Usage: node tests/regression.mjs [--list] [--from <id|position>] [--to <id|position>]
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// stable ids; `requires` names the groups whose success a group needs, none here:
// every group builds what it uses itself
const CASES = [
  { id: "docs", script: "test:docs", requires: [] },
  { id: "compose", script: "test:compose", requires: [] },
  { id: "unit", script: "test:unit", requires: [] },
  { id: "lock", script: "test:lock", requires: [] },
  { id: "audit", script: "test:audit", requires: [] },
  { id: "image", script: "test:image", requires: [] },
  { id: "e2e", script: "test:e2e", requires: [] }
];
const IDS = CASES.map((c) => c.id);
const JOURNAL = resolve(process.env.REGRESSION_JOURNAL?.trim() || "build/regression.json");
const LOCK = `${JOURNAL}.lock`;

function fail(message) {
  console.error(`regression: ${message}`);
  process.exit(2);
}

function option(name) {
  const at = process.argv.indexOf(name);
  if (at === -1) return undefined;
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith("--")) fail(`${name} needs a test id or a position`);
  return value;
}

function position(value, fallback) {
  if (value === undefined) return fallback;
  if (IDS.includes(value)) return IDS.indexOf(value);
  if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= IDS.length) return Number(value) - 1;
  fail(`unknown test id or position «${value}»; known: ${IDS.map((id, i) => `${i + 1} ${id}`).join(", ")}`);
}

/** the identity of the files a test reads: every tracked and every new, not ignored file */
function sourceIdentity() {
  const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
  if (listed.status !== 0) return `no-git-${Date.now()}`;
  const hash = createHash("sha256");
  for (const file of [...new Set(listed.stdout.split("\0").filter(Boolean))].sort()) {
    hash.update(`${file}\0`);
    hash.update(existsSync(file) ? readFileSync(file) : "deleted");
    hash.update("\0");
  }
  return hash.digest("hex");
}

function save(state) {
  mkdirSync(dirname(JOURNAL), { recursive: true });
  const temporary = `${JOURNAL}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, JOURNAL);
}

// the runner and each direct npm child hold the locked file open for their lifetime
let lockFd;

/**
 * One run at a time: this process opens the lock file and `flock` (util-linux)
 * takes an exclusive lock on that open file. The lock belongs to the open file,
 * which the main process and its direct npm child hold. The kernel keeps it
 * until both close it, including after the main process died while npm still
 * waits for its test group. No age or stored process number decides admission.
 */
function takeLock() {
  mkdirSync(dirname(LOCK), { recursive: true });
  lockFd = openSync(LOCK, "a");
  const taken = spawnSync("flock", ["-n", "-x", "3"], { stdio: ["ignore", "inherit", "inherit", lockFd] });
  if (taken.status === 1) fail(`another regression of this project runs (${LOCK})`);
  if (taken.status !== 0) fail(`the lock ${LOCK} could not be taken: ${taken.error?.code === "ENOENT" ? "flock of util-linux is required" : `flock ended with ${taken.status ?? taken.signal}`}`);
  return () => closeSync(lockFd);
}

/** an asynchronous child that inherits the locked file as descriptor 3 and so keeps the lock while it runs */
function runScript(script) {
  return new Promise((done) => {
    const child = spawn("npm", ["run", script], { stdio: ["inherit", "inherit", "inherit", lockFd] });
    child.on("error", () => done(1));
    child.on("close", (status) => done(status ?? 1));
  });
}

if (process.argv.includes("--list")) {
  CASES.forEach((c, i) => console.log(`${i + 1} ${c.id} (npm run ${c.script}; requires: ${c.requires.join(", ") || "none"})`));
  process.exit(0);
}

const first = position(option("--from"), 0);
const last = position(option("--to"), IDS.length - 1);
if (first > last) fail("--from lies after --to");
const requested = new Set(IDS.slice(first, last + 1));
const selected = new Set(requested);
const expand = (id) => CASES.find((c) => c.id === id).requires.forEach((r) => { selected.add(r); expand(r); });
[...requested].forEach(expand);
const expanded = [...selected].filter((id) => !requested.has(id));

const release = takeLock();
const source = sourceIdentity();
let state = existsSync(JOURNAL) ? JSON.parse(readFileSync(JOURNAL, "utf8")) : undefined;
// a journal of another inventory or of the earlier format starts afresh
if (!state || JSON.stringify(state.inventory) !== JSON.stringify(CASES) || state.version !== 2) {
  state = { version: 2, inventory: CASES, last: {}, running: null, attempts: [] };
}
if (state.running) console.log(`regression: resuming, «${state.running}» was interrupted`);
state.running = null;
save(state);

const greenNow = (id) => state.last[id]?.outcome === "passed" && state.last[id].source === source;
const neverGreen = (id) => state.last[id]?.outcome !== "passed";

async function run(c, kind) {
  const missing = c.requires.filter((r) => !greenNow(r));
  if (missing.length) {
    console.log(`regression: ${c.id} blocked by ${missing.join(", ")}`);
    return;
  }
  state.running = c.id;
  save(state);
  console.log(`\n=== regression ${kind}: ${c.id} (npm run ${c.script})`);
  const started = Date.now();
  const code = await runScript(c.script);
  const record = { id: c.id, kind, source, seconds: Math.round((Date.now() - started) / 1000), exit: code, outcome: code === 0 ? "passed" : "failed" };
  state.attempts.push(record);
  state.last[c.id] = record;
  state.running = null;
  save(state);
  console.log(`=== regression: ${c.id} ${record.outcome} in ${record.seconds}s`);
}

// first what never passed or failed last, then the catch-up of what passed on other files
for (const c of CASES) if (selected.has(c.id) && neverGreen(c.id)) await run(c, "repair");
for (const c of CASES) if (selected.has(c.id) && !greenNow(c.id) && !neverGreen(c.id)) await run(c, "catch-up");
release();

const green = IDS.filter(greenNow);
const failed = IDS.filter((id) => state.last[id]?.outcome === "failed");
const pending = IDS.length - green.length - failed.length;
const approved = green.length === IDS.length;
const pct = (n) => `${((100 * n) / IDS.length).toFixed(0)}%`;
console.log(`\nregression: ${green.length}/${IDS.length} passed on the current files (${pct(green.length)}), ${failed.length} failed (${pct(failed.length)})${failed.length ? `: ${failed.join(", ")}` : ""}, ${pending} pending; selected ${selected.size}${expanded.length ? `, added as prerequisite: ${expanded.join(", ")}` : ""}; journal ${JOURNAL}`);
console.log(approved ? "regression: APPROVED, every group passed on the current files" : "regression: NOT approved yet");
process.exit([...selected].every(greenNow) ? 0 : 1);
