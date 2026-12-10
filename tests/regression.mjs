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
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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

/**
 * What a test reads, measured now: every tracked and every new, not ignored file,
 * once by its bytes (the identity) and once by its modification time. A group
 * counts as passed only when both are the same before and after it ran, so an
 * edit during the group, also one that is undone before the group ends, takes
 * its pass away.
 */
// without git no file list exists; the identity of such a run stays the one of its start
const WITHOUT_GIT = `no-git-${Date.now()}`;
function sourceSnapshot() {
  const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
  if (listed.status !== 0) return { identity: WITHOUT_GIT, times: WITHOUT_GIT };
  const content = createHash("sha256");
  const times = createHash("sha256");
  for (const file of [...new Set(listed.stdout.split("\0").filter(Boolean))].sort()) {
    const present = existsSync(file);
    content.update(`${file}\0`);
    content.update(present ? readFileSync(file) : "deleted");
    content.update("\0");
    times.update(`${file}\0${present ? statSync(file).mtimeMs : "deleted"}\0`);
  }
  return { identity: content.digest("hex"), times: times.digest("hex") };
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
const begin = sourceSnapshot();
// the files as they are now; measured again before and after every group and at the end
let current = begin;
let state = existsSync(JOURNAL) ? JSON.parse(readFileSync(JOURNAL, "utf8")) : undefined;
// a journal of another inventory or of the earlier format starts afresh
if (!state || JSON.stringify(state.inventory) !== JSON.stringify(CASES) || state.version !== 2) {
  state = { version: 2, inventory: CASES, last: {}, running: null, attempts: [] };
}
if (state.running) console.log(`regression: resuming, «${state.running}» was interrupted`);
state.running = null;
save(state);

const greenNow = (id) => state.last[id]?.outcome === "passed" && state.last[id].source === current.identity;
const neverGreen = (id) => state.last[id]?.outcome !== "passed";

async function run(c, kind) {
  // the files are read first, because they may have changed since the last measurement, and the
  // prerequisites must have passed on exactly these files before the group starts
  const before = sourceSnapshot();
  current = before;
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
  const after = sourceSnapshot();
  current = after;
  const unchanged = after.identity === before.identity && after.times === before.times;
  const outcome = code !== 0 ? "failed" : unchanged ? "passed" : "changed";
  const record = { id: c.id, kind, source: before.identity, seconds: Math.round((Date.now() - started) / 1000), exit: code, outcome };
  state.attempts.push(record);
  state.last[c.id] = record;
  state.running = null;
  save(state);
  if (outcome === "changed") console.log(`=== regression: ${c.id} ended with 0, but its files changed while it ran, so its pass does not count`);
  console.log(`=== regression: ${c.id} ${record.outcome} in ${record.seconds}s`);
}

// first what never passed or failed last, then the catch-up of what passed on other files
for (const c of CASES) if (selected.has(c.id) && neverGreen(c.id)) await run(c, "repair");
for (const c of CASES) if (selected.has(c.id) && !greenNow(c.id) && !neverGreen(c.id)) await run(c, "catch-up");
release();

// the verdict rests on the files as they are now, not on those of the start
const ending = sourceSnapshot();
current = ending;
if (ending.identity !== begin.identity) console.log("regression: the files changed during this run; only a group that ran on the current files counts");

const green = IDS.filter(greenNow);
const failed = IDS.filter((id) => ["failed", "changed"].includes(state.last[id]?.outcome));
const pending = IDS.length - green.length - failed.length;
const approved = green.length === IDS.length;
const pct = (n) => `${((100 * n) / IDS.length).toFixed(0)}%`;
console.log(`\nregression: ${green.length}/${IDS.length} passed on the current files (${pct(green.length)}), ${failed.length} failed (${pct(failed.length)})${failed.length ? `: ${failed.join(", ")}` : ""}, ${pending} pending; selected ${selected.size}${expanded.length ? `, added as prerequisite: ${expanded.join(", ")}` : ""}; journal ${JOURNAL}`);
console.log(approved ? "regression: APPROVED, every group passed on the current files" : "regression: NOT approved yet");
process.exit([...selected].every(greenNow) ? 0 : 1);
