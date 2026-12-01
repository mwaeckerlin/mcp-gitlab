// The regression of this project: every test group, each as its own npm
// script, in one run that a failed group does not stop. The journal
// (REGRESSION_JOURNAL, default build/regression.json) records the running group
// before it starts and its result as soon as it ends, so an interrupted run
// resumes with the group that was cut off and keeps every group that passed.
// A run with failures is followed by repair rounds over the failed groups only,
// and once every group has passed, by one complete final run on the same files;
// only that final run approves. A changed file turns a final run back into a
// repair round.
//
// Usage: node tests/regression.mjs [--list] [--from <id|position>] [--to <id|position>]
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

/**
 * One run at a time: a helper process holds an exclusive flock (util-linux) on the
 * lock file and ends when this process closes its stdin, also when this process
 * dies, so the kernel releases the lock and no age or pid decides who owns it.
 */
async function takeLock() {
  mkdirSync(dirname(LOCK), { recursive: true });
  const holder = spawn("flock", ["-n", "-x", LOCK, "sh", "-c", "echo held; cat > /dev/null"], { stdio: ["pipe", "pipe", "inherit"] });
  const outcome = await new Promise((done) => {
    let text = "";
    holder.stdout.on("data", (chunk) => {
      text += chunk;
      if (text.includes("held")) done("held");
    });
    holder.on("error", (error) => done(error.code === "ENOENT" ? "no flock" : error.message));
    holder.on("close", (status) => done(status === 1 ? "busy" : `flock ended with ${status}`));
  });
  if (outcome === "busy") fail(`another regression of this project runs (${LOCK})`);
  if (outcome !== "held") fail(`the lock ${LOCK} could not be taken: ${outcome}${outcome === "no flock" ? "; flock of util-linux is required" : ""}`);
  holder.unref();
  holder.stdout.unref();
  holder.stdin.unref();
  return () => holder.stdin.end();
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
const partial = first !== 0 || last !== IDS.length - 1;

const release = await takeLock();
const source = sourceIdentity();
let state = existsSync(JOURNAL) ? JSON.parse(readFileSync(JOURNAL, "utf8")) : undefined;
if (!state || state.phase === "done" || JSON.stringify(state.inventory) !== JSON.stringify(CASES)) {
  state = { source, inventory: CASES, phase: "final", round: 1, passed: {}, results: {}, running: null, attempts: [] };
} else if (state.source !== source) {
  // changed files: a final run is no longer valid; the groups that passed keep their result for the repair round
  if (state.phase === "final") state.phase = "repair";
  state.results = {};
  state.source = source;
}
if (state.running) console.log(`regression: resuming, «${state.running}» was interrupted`);
state.running = null;
save(state);

/** an asynchronous child, so that the timer of the lock keeps touching it while the group runs */
function runScript(script) {
  return new Promise((done) => {
    const child = spawn("npm", ["run", script], { stdio: "inherit" });
    child.on("error", () => done(1));
    child.on("close", (status) => done(status ?? 1));
  });
}

async function runRound() {
  const phase = state.phase;
  const known = phase === "final" ? state.results : state.passed;
  for (const c of CASES) {
    if (!selected.has(c.id)) continue;
    if (known[c.id]?.outcome === "passed" || state.results[c.id]) continue;
    const missing = c.requires.filter((r) => known[r]?.outcome !== "passed");
    if (missing.length) {
      console.log(`regression: ${c.id} blocked by ${missing.join(", ")}`);
      continue;
    }
    state.running = c.id;
    save(state);
    console.log(`\n=== regression ${phase} round ${state.round}: ${c.id} (npm run ${c.script})`);
    const started = Date.now();
    const code = await runScript(c.script);
    const record = { id: c.id, phase, round: state.round, seconds: Math.round((Date.now() - started) / 1000), exit: code, outcome: code === 0 ? "passed" : "failed" };
    state.attempts.push(record);
    state.results[c.id] = record;
    if (code === 0) state.passed[c.id] = record;
    else delete state.passed[c.id];
    state.running = null;
    save(state);
    console.log(`=== regression: ${c.id} ${record.outcome} in ${record.seconds}s`);
  }
}

await runRound();
let approved = false;
const roundComplete = IDS.every((id) => state.results[id] || (state.phase !== "final" && state.passed[id]?.outcome === "passed"));
if (!partial && roundComplete) {
  const failedNow = IDS.filter((id) => state.results[id]?.outcome === "failed");
  if (state.phase === "final" && failedNow.length === 0) {
    approved = true;
    state.phase = "done";
  } else {
    const allPassed = IDS.every((id) => state.passed[id]?.outcome === "passed");
    state.phase = allPassed ? "final" : "repair";
    state.round += 1;
    state.results = {};
    save(state);
    if (allPassed) {
      console.log("\nregression: every group has passed; the complete final run follows");
      await runRound();
      approved = IDS.every((id) => state.results[id]?.outcome === "passed");
      state.phase = approved ? "done" : "repair";
      if (!approved) {
        state.round += 1;
        state.results = {};
      }
    }
  }
  save(state);
}
release();

const evidence = state.phase === "done" ? Object.fromEntries(IDS.map((id) => [id, state.passed[id]])) : state.phase === "final" ? state.results : state.passed;
const failed = IDS.filter((id) => state.attempts.at(-1) && state.attempts.filter((a) => a.id === id).at(-1)?.outcome === "failed" && evidence[id]?.outcome !== "passed");
const passedCount = IDS.filter((id) => evidence[id]?.outcome === "passed").length;
const pct = (n) => `${((100 * n) / IDS.length).toFixed(0)}%`;
console.log(`\nregression: ${passedCount}/${IDS.length} passed (${pct(passedCount)}), ${failed.length} failed (${pct(failed.length)})${failed.length ? `: ${failed.join(", ")}` : ""}, ${IDS.length - passedCount - failed.length} pending; selected ${selected.size}${expanded.length ? `, added as prerequisite: ${expanded.join(", ")}` : ""}; journal ${JOURNAL}`);
console.log(approved ? "regression: APPROVED — every group passed in one complete final run" : partial ? "regression: partial run, no approval" : "regression: NOT approved");
process.exit(approved || (partial && failed.filter((id) => selected.has(id)).length === 0) ? 0 : 1);
