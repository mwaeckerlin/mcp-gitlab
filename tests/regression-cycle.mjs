// Cycle contract of tests/regression.mjs, with the real command line and a fake
// `npm` first in PATH that records which group runs and fails on demand: a
// failure, the repair after a source change, the catch-up of the groups green
// on other files, a run with nothing left to do, and the resume after an
// interrupted group. No test group of the project runs.
//
// Usage: node tests/regression-cycle.mjs
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REGRESSION = resolve(dirname(fileURLToPath(import.meta.url)), "regression.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "regression-cycle-"));
const WORK = join(ROOT, "checkout");
const BIN = join(ROOT, "bin");
const RECORD = join(ROOT, "record.log");
const CONTROL = join(ROOT, "control.json");
const JOURNAL = join(ROOT, "journal", "regression.json");
let passed = 0;
const failed = [];

mkdirSync(WORK);
mkdirSync(BIN);
spawnSync("git", ["init", "-q"], { cwd: WORK });
writeFileSync(join(WORK, "source.txt"), "state A\n");
// the fake npm: `npm run <script>` appends the script to the record and fails
// for the scripts control.json names under fail
writeFileSync(join(BIN, "npm"), `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const script = process.argv[3];
appendFileSync(${JSON.stringify(RECORD)}, script + "\\n");
const control = JSON.parse(readFileSync(${JSON.stringify(CONTROL)}, "utf8"));
process.exit((control.fail ?? []).includes(script) ? 1 : 0);
`);
chmodSync(join(BIN, "npm"), 0o755);
const env = { ...process.env, PATH: `${BIN}:${process.env.PATH}`, REGRESSION_JOURNAL: JOURNAL };
const groups = spawnSync("node", [REGRESSION, "--list"], { encoding: "utf8" }).stdout
  .split("\n").filter(Boolean).map((line) => line.match(/^\d+ (\S+) \(npm run (\S+);/)).map((m) => ({ id: m[1], script: m[2] }));
const scriptOf = (id) => groups.find((g) => g.id === id).script;
const all = groups.map((g) => g.script);

/** one real invocation with the given control and arguments: its status, output and the scripts it ran */
function invoke(control, args = []) {
  writeFileSync(CONTROL, JSON.stringify(control));
  writeFileSync(RECORD, "");
  const result = spawnSync("node", [REGRESSION, ...args], { cwd: WORK, env, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}`, ran: readFileSync(RECORD, "utf8").split("\n").filter(Boolean) };
}

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed.push(name);
    console.log(`  FAIL  ${name}: ${detail}`);
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("==> Cycle contract: tests/regression.mjs");
try {
  const unit = scriptOf("unit");
  const image = scriptOf("image");

  // state A: every group runs once, unit fails, the rest goes on
  const first = invoke({ fail: [unit] });
  check("failure_does_not_stop_the_other_groups", first.status !== 0 && same(first.ran, all), `exit ${first.status}, ran ${first.ran.join(" ")}`);

  // state B, the repair: unit first, then the catch-up of the groups green on state A
  writeFileSync(join(WORK, "source.txt"), "state B\n");
  const second = invoke({});
  const catchUp = all.filter((s) => s !== unit);
  check("repair_first_then_catch_up_of_the_groups_green_on_other_files", second.status === 0 && same(second.ran, [unit, ...catchUp]), `exit ${second.status}, ran ${second.ran.join(" ")}`);
  check("approved_once_every_group_passed_on_the_current_files", second.output.includes("APPROVED"), second.output);

  // state B again: nothing left to run
  const third = invoke({});
  check("nothing_runs_again_on_the_same_files", third.status === 0 && same(third.ran, []), `exit ${third.status}, ran ${third.ran.join(" ")}`);

  // state C: the catch-up reaches the groups before image, then the journal
  // holds image as the running group, the state a run leaves when it ends
  // while image runs; the resume runs image and every group after it, and
  // nothing before
  writeFileSync(join(WORK, "source.txt"), "state C\n");
  const before = all.slice(0, all.indexOf(image));
  const partial = invoke({}, ["--to", String(before.length)]);
  check("catch_up_of_the_groups_before_the_interruption", partial.status === 0 && same(partial.ran, before), `exit ${partial.status}, ran ${partial.ran.join(" ")}`);
  const journal = JSON.parse(readFileSync(JOURNAL, "utf8"));
  writeFileSync(JOURNAL, JSON.stringify({ ...journal, running: "image" }));
  const resumed = invoke({});
  check(
    "resume_runs_the_interrupted_group_and_the_rest",
    resumed.status === 0 && resumed.output.includes("«image» was interrupted") && same(resumed.ran, all.slice(all.indexOf(image))),
    `exit ${resumed.status}, ran ${resumed.ran.join(" ")}: ${resumed.output}`
  );
} finally {
  rmSync(ROOT, { recursive: true, force: true });
}

console.log(`\n==> Cycle contract results: ${passed} passed, ${failed.length} failed`);
if (failed.length) {
  console.log(`==> Failed contracts: ${failed.join(" ")}`);
  process.exit(1);
}
