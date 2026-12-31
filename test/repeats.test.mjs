import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import loopBreaker from "../extensions/loop-breaker/index.ts";
import { MAX_REFUSALS, onlyLooks, Repeats } from "../extensions/loop-breaker/repeats.ts";

/** Runs a command unless it is refused; true when it ran.
 * @param {Repeats} r @param {string} command @param {string} [output] @param {string} [files] */
function run(r, command, output = "ok", files = "v1") {
  if (r.check(command, () => files) > 0) return false;
  r.ran(command, output, files);
  return true;
}

const SUMMARY = 'echo "Time: $(( ($(date +%s) - $(cat .start_time)) / 60 ))"';

test("the same commands in turns are refused at the third round, new summaries in between or not", () => {
  const r = new Repeats();
  const ran = [];
  for (let i = 0; i < 3; i++) ran.push(run(r, SUMMARY, `Time: ${30 + i}`), run(r, "git status --short && git log --oneline", "abc"), run(r, `echo "done, version ${i}"`));
  assert.deepEqual(ran, [true, true, true, true, true, true, false, false, true]);
});

test("progress starts the count over", () => {
  const twice = () => {
    const r = new Repeats();
    for (let i = 0; i < 2; i++) assert.ok(run(r, "npm test", "pass") && run(r, "git status", "clean"));
    return r;
  };
  assert.equal(run(twice(), "git status", "clean"), false);
  assert.ok(run(twice(), "git status", "clean", "v2"), "a file changed");
  let r = twice();
  run(r, 'git commit -m "next step"');
  assert.ok(run(r, "git status", "clean"), "a new command that does something");
  r = twice();
  assert.ok(run(r, "sleep 5; git status", "clean") && run(r, "git status", "clean"), "time was given to pass");
  r = twice();
  r.reset();
  assert.ok(run(r, "git status", "clean"), "an edit or a new request");
  r = new Repeats();
  for (const state of ["queued", "building", "testing", "done"]) assert.ok(run(r, "gh run view", state) && run(r, "git status", "clean"), "the result differs");
});

test("too many files to compare: nothing is refused", () => {
  const r = new Repeats();
  for (let i = 0; i < 6; i++) {
    assert.equal(r.check("git status", () => undefined), 0);
    r.ran("git status", "x", undefined);
  }
});

test("commands that only show something", () => {
  for (const c of [SUMMARY, "cd app && git status --short | head -3", "ls 2>/dev/null; cat a"]) assert.ok(onlyLooks(c), c);
  for (const c of ["echo x > a", "git commit -m x", "npm test", "echo $(rm a)", "python3 x.py"]) assert.ok(!onlyLooks(c), c);
});

/** @param {(s: { root: string, ctx: any, handlers: Record<string, any>, notes: string[], aborts: () => number, call: (command: string) => any }) => void} body */
function withExtension(body) {
  const root = mkdtempSync(join(tmpdir(), "castaway-repeats-"));
  try {
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "a.js"), "1");
    /** @type {Record<string, any>} */
    const handlers = {};
    /** @type {string[]} */
    const notes = [];
    let aborts = 0;
    loopBreaker(/** @type {any} */ ({ on: (/** @type {string} */ n, /** @type {unknown} */ fn) => (handlers[n] = fn), sendMessage() {} }));
    const ctx = { cwd: root, hasUI: true, abort: () => aborts++, ui: { notify: (/** @type {string} */ t) => notes.push(t) } };
    const call = (/** @type {string} */ command) => {
      const blocked = handlers.tool_call({ toolName: "bash", input: { command } }, ctx);
      if (!blocked) handlers.tool_result?.({ toolName: "bash", input: { command }, isError: false, content: [{ type: "text", text: "ok" }] }, ctx);
      return blocked;
    };
    body({ root, ctx, handlers, notes, aborts: () => aborts, call });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the extension refuses the repeat, then stops a model that insists", () => {
  withExtension(({ root, handlers, notes, aborts, call }) => {
    const round = () => [call("ls"), call("git status")];
    for (let i = 0; i < 2; i++) assert.deepEqual(round(), [undefined, undefined]);
    assert.match(call("ls").reason, /give your final answer now/);
    writeFileSync(join(root, "a.js"), "22");
    assert.equal(call("ls"), undefined, "a file changed");

    handlers.before_agent_start({ messageType: "user" });
    for (let i = 0; i < 2; i++) round();
    let refused = 0;
    while (aborts() === 0 && refused < 20) refused += round().filter(Boolean).length;
    assert.ok(refused >= MAX_REFUSALS && refused <= MAX_REFUSALS + 1);
    assert.match(notes[0] ?? "", /kept running the same commands/);
    handlers.before_agent_start({ messageType: "user" });
    assert.equal(call("ls"), undefined, "a new request starts fresh");
  });
});

test("CASTAWAY_NO_WATCHDOG=1 leaves only the rule for calls in a row", () => {
  process.env.CASTAWAY_NO_WATCHDOG = "1";
  try {
    withExtension(({ call }) => {
      for (let i = 0; i < 5; i++) assert.ok(!call("ls") && !call("git status"));
      call("ls");
      call("ls");
      assert.ok(call("ls"));
    });
  } finally {
    delete process.env.CASTAWAY_NO_WATCHDOG;
  }
});
