// Lock contract of tests/regression.mjs, with the real command line. The lock is
// an exclusive flock that a helper process holds for the life of the run, so no
// age and no pid decide who owns it: one of several simultaneous invocations
// gets it, a paused holder keeps it, a holder that ends abruptly loses it to the kernel.
//
// Usage: node tests/regression-lock.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REGRESSION = resolve(dirname(fileURLToPath(import.meta.url)), "regression.mjs");
const WORK = mkdtempSync(join(tmpdir(), "regression-lock-"));
const BUSY = "another regression of this project runs";
let passed = 0;
const failed = [];

// the group `docs` runs 6s, every other group ends at once
writeFileSync(join(WORK, "package.json"), JSON.stringify({
  name: "lock-contract",
  version: "0.0.0",
  scripts: {
    "test:docs": "node -e \"setTimeout(() => {}, 6000)\"",
    "test:compose": "node -e 0",
    "test:unit": "node -e 0",
    "test:lock": "node -e 0",
    "test:audit": "node -e 0",
    "test:image": "node -e 0",
    "test:e2e": "node -e 0"
  }
}));
const env = { ...process.env, REGRESSION_JOURNAL: join(WORK, "journal.json") };
const LOCK = `${env.REGRESSION_JOURNAL}.lock`;

/** one real invocation: a partial run of one group; `ended` resolves with its exit status and output */
function invoke(group) {
  const child = spawn("node", [REGRESSION, "--from", group, "--to", group], { cwd: WORK, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const ended = new Promise((done) => child.on("close", (status, signal) => done({ status, signal, output })));
  return { child, ended };
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed.push(name);
    console.log(`  FAIL  ${name}: ${detail}`);
  }
}

console.log("==> Lock contract: tests/regression.mjs");
try {
  // five invocations at the same moment: exactly one runs, four are refused
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => invoke("docs").ended));
  const ran = results.filter((r) => r.status === 0).length;
  const refused = results.filter((r) => r.status === 2 && r.output.includes(BUSY)).length;
  check("one_of_five_simultaneous_invocations_runs", ran === 1 && refused === 4, `${ran} ran and ${refused} were refused`);

  // a holder that is paused keeps its lock, however long it stays paused; the
  // journal is removed, because a group that passed is not run again
  rmSync(env.REGRESSION_JOURNAL, { force: true });
  const paused = invoke("docs");
  await pause(2000);
  paused.child.kill("SIGSTOP");
  await pause(4000);
  const meanwhile = await invoke("compose").ended;
  check("paused_holder_keeps_its_lock", meanwhile.status === 2 && meanwhile.output.includes(BUSY), `exit ${meanwhile.status}: ${meanwhile.output}`);
  paused.child.kill("SIGCONT");
  const finished = await paused.ended;
  check("paused_holder_finishes_after_it_continues", finished.status === 0, `exit ${finished.status}: ${finished.output}`);

  // a normal end frees the lock
  const after = await invoke("compose").ended;
  check("lock_free_after_a_normal_end", after.status === 0, `exit ${after.status}: ${after.output}`);

  // a holder that ends without cleaning up loses its lock to the kernel
  rmSync(env.REGRESSION_JOURNAL, { force: true });
  const abrupt = invoke("docs");
  await pause(2000);
  abrupt.child.kill();
  await abrupt.ended;
  await pause(1000);
  const afterAbrupt = await invoke("compose").ended;
  check("lock_of_an_abruptly_ended_holder_is_free", afterAbrupt.status === 0, `exit ${afterAbrupt.status}: ${afterAbrupt.output}`);
  check("leftover_lock_file_does_not_hold_the_lock", existsSync(LOCK), `the lock file ${LOCK} does not exist`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n==> Lock contract results: ${passed} passed, ${failed.length} failed`);
if (failed.length) {
  console.log(`==> Failed contracts: ${failed.join(" ")}`);
  process.exit(1);
}
