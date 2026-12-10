// Source contract of tests/regression.mjs, with the real command line and a fake
// `npm` first in PATH that records which group runs and edits a file while a
// group runs: the files are measured before and after every group and at the
// end, so an edit during a group, also one that is undone before the group ends,
// takes the pass of that group away, the approval rests on the files at the end,
// and a resume runs only what lost its pass. No test group of the project runs.
//
// Usage: node tests/regression-source.mjs
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REGRESSION = resolve(dirname(fileURLToPath(import.meta.url)), "regression.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "regression-source-"));
const WORK = join(ROOT, "checkout");
const BIN = join(ROOT, "bin");
const RECORD = join(ROOT, "record.log");
const CONTROL = join(ROOT, "control.json");
const JOURNAL = join(ROOT, "journal", "regression.json");
const SOURCE = join(WORK, "source.txt");
let passed = 0;
const failed = [];

mkdirSync(WORK);
mkdirSync(BIN);
spawnSync("git", ["init", "-q"], { cwd: WORK });
writeFileSync(SOURCE, "state A\n");
// the fake npm: `npm run <script>` appends the script to the record, then writes the
// steps control.json names for it (a file and its new content) one after the other
writeFileSync(join(BIN, "npm"), `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const script = process.argv[3];
appendFileSync(${JSON.stringify(RECORD)}, script + "\\n");
const control = JSON.parse(readFileSync(${JSON.stringify(CONTROL)}, "utf8"));
for (const step of control.edit?.[script] ?? []) {
  writeFileSync(step.file, step.content);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
}
process.exit(0);
`);
chmodSync(join(BIN, "npm"), 0o755);
// a fake git in front of the real one: it counts the file listings of the runner and writes a file right
// before the listing the control names, then lets the real git answer
const REAL_GIT = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
const COUNT = join(ROOT, "git-count");
writeFileSync(join(BIN, "git"), `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
if (process.argv[2] === "ls-files") {
  const count = (existsSync(${JSON.stringify(COUNT)}) ? Number(readFileSync(${JSON.stringify(COUNT)}, "utf8")) : 0) + 1;
  writeFileSync(${JSON.stringify(COUNT)}, String(count));
  const control = JSON.parse(readFileSync(${JSON.stringify(CONTROL)}, "utf8"));
  if (control.gitEditAt === count) writeFileSync(${JSON.stringify(SOURCE)}, control.gitEditContent);
}
const result = spawnSync(${JSON.stringify(REAL_GIT)}, process.argv.slice(2), { stdio: "inherit" });
process.exit(result.status ?? 1);
`);
chmodSync(join(BIN, "git"), 0o755);
const env = { ...process.env, PATH: `${BIN}:${process.env.PATH}`, REGRESSION_JOURNAL: JOURNAL };
const groups = spawnSync("node", [REGRESSION, "--list"], { encoding: "utf8" }).stdout
  .split("\n").filter(Boolean).map((line) => line.match(/^\d+ (\S+) \(npm run (\S+);/)).map((m) => ({ id: m[1], script: m[2] }));
const all = groups.map((g) => g.script);
const first = groups[0];
const middle = groups[2];
const last = groups[groups.length - 1];

/** one real invocation with the edits the control names: its status, output and the scripts it ran */
function invoke(edit = {}, args = [], extra = {}, runner = REGRESSION) {
  writeFileSync(CONTROL, JSON.stringify({ edit, ...extra }));
  writeFileSync(RECORD, "");
  writeFileSync(COUNT, "0");
  const result = spawnSync("node", [runner, ...args], { cwd: WORK, env, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}`, ran: readFileSync(RECORD, "utf8").split("\n").filter(Boolean) };
}
const outcome = (id) => JSON.parse(readFileSync(JOURNAL, "utf8")).last[id]?.outcome;
const write = (content) => ({ file: SOURCE, content });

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

console.log("==> Source contract: tests/regression.mjs");
try {
  // nothing changes: every group runs once and the files are approved
  const green = invoke();
  check("unchanged_files_end_green_and_approved", green.status === 0 && same(green.ran, all) && green.output.includes("APPROVED"), `exit ${green.status}, ran ${green.ran.join(" ")}: ${green.output}`);

  // a file changes while a middle group runs: that group does not pass, the run is not approved
  writeFileSync(SOURCE, "state B\n");
  const edited = invoke({ [middle.script]: [write("state C\n")] });
  check("change_during_a_group_takes_its_pass_away", edited.status !== 0 && outcome(middle.id) === "changed" && edited.output.includes("its pass does not count"), `exit ${edited.status}, outcome ${outcome(middle.id)}: ${edited.output}`);
  check("change_during_a_group_is_not_approved", !edited.output.includes("APPROVED") && edited.output.includes("NOT approved yet"), edited.output);
  // the resume reruns the group that lost its pass first, then the groups before it that ran on the old files;
  // the groups after it ran on the files as they are now and stay
  const resumed = invoke();
  const beforeIt = all.slice(0, groups.indexOf(middle));
  check("resume_runs_the_group_that_lost_its_pass_first_and_the_stale_ones_after_it", resumed.status === 0 && resumed.ran[0] === middle.script && same([...resumed.ran.slice(1)].sort(), [...beforeIt].sort()) && resumed.output.includes("APPROVED"), `exit ${resumed.status}, ran ${resumed.ran.join(" ")}: ${resumed.output}`);

  // an edit that is undone before the group ends changes the modification time and not the bytes
  writeFileSync(SOURCE, "state G\n");
  const restored = invoke({ [first.script]: [write("state H\n"), write("state G\n")] });
  check("edit_and_restore_during_a_group_takes_its_pass_away", restored.status !== 0 && outcome(first.id) === "changed", `exit ${restored.status}, outcome ${outcome(first.id)}: ${restored.output}`);
  const afterRestore = invoke();
  check("resume_after_edit_and_restore_runs_only_that_group", afterRestore.status === 0 && same(afterRestore.ran, [first.script]) && afterRestore.output.includes("APPROVED"), `exit ${afterRestore.status}, ran ${afterRestore.ran.join(" ")}`);

  // a change during the last group: the verdict rests on the files at the end
  writeFileSync(SOURCE, "state I\n");
  const lastEdit = invoke({ [last.script]: [write("state E\n")] });
  check("change_during_the_last_group_ends_not_approved_and_non_zero", lastEdit.status !== 0 && outcome(last.id) === "changed" && !lastEdit.output.includes("APPROVED"), `exit ${lastEdit.status}, outcome ${outcome(last.id)}: ${lastEdit.output}`);
  const afterLast = invoke();
  check("resume_after_a_change_in_the_last_group_runs_that_group_first_and_the_stale_ones_after_it", afterLast.status === 0 && afterLast.ran[0] === last.script && same([...afterLast.ran.slice(1)].sort(), all.filter((s) => s !== last.script).sort()) && afterLast.output.includes("APPROVED"), `exit ${afterLast.status}, ran ${afterLast.ran.join(" ")}`);

  // approved files, nothing changed: nothing runs and the run stays green
  const quiet = invoke();
  check("approved_unchanged_files_run_nothing_and_stay_green", quiet.status === 0 && same(quiet.ran, []) && quiet.output.includes("APPROVED"), `exit ${quiet.status}, ran ${quiet.ran.join(" ")}`);

  // a file edited between two invocations is a new start, not a change during a group
  writeFileSync(SOURCE, "state F\n");
  const next = invoke();
  check("edit_between_two_runs_reruns_every_group_on_the_new_files", next.status === 0 && same(next.ran, all) && next.output.includes("APPROVED"), `exit ${next.status}, ran ${next.ran.join(" ")}`);

  // a dependent is admitted on the files as they are when it starts: the prerequisite must have passed on exactly those
  const DEPENDENT = join(ROOT, "regression-dependent.mjs");
  const second = groups[1];
  const source = readFileSync(REGRESSION, "utf8");
  const wanted = `{ id: "${second.id}", script: "${second.script}", requires: [] }`;
  check("the_dependent_runner_copy_was_built", source.includes(wanted), "the inventory has another form");
  writeFileSync(DEPENDENT, source.replace(wanted, `{ id: "${second.id}", script: "${second.script}", requires: ["${first.id}"] }`));
  writeFileSync(SOURCE, "state J\n");
  rmSync(join(ROOT, "journal"), { recursive: true, force: true });
  // the fake git writes the file right before the listing that admits the dependent (1 start, 2 and 3 around
  // the prerequisite, 4 before the dependent)
  const blocked = invoke({}, [], { gitEditAt: 4, gitEditContent: "state K\n" }, DEPENDENT);
  check("source_change_before_the_dependent_starts_keeps_it_from_starting", blocked.status !== 0 && !blocked.ran.includes(second.script) && blocked.output.includes(`${second.id} blocked by ${first.id}`), `exit ${blocked.status}, ran ${blocked.ran.join(" ")}: ${blocked.output}`);
  const rebuilt = invoke({}, [], {}, DEPENDENT);
  check("resume_runs_the_dependent_after_its_prerequisite_passed_on_the_current_files", rebuilt.status === 0 && same(rebuilt.ran, [second.script]) && rebuilt.output.includes("APPROVED"), `exit ${rebuilt.status}, ran ${rebuilt.ran.join(" ")}: ${rebuilt.output}`);
} finally {
  rmSync(ROOT, { recursive: true, force: true });
}

console.log(`\n==> Source contract results: ${passed} passed, ${failed.length} failed`);
if (failed.length) {
  console.log(`==> Failed contracts: ${failed.join(" ")}`);
  process.exit(1);
}
