import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import permissions from "../extensions/permissions/index.ts";
import { ApprovalPrompt, printable } from "../extensions/permissions/prompt.ts";

const OPTIONS = ["Yes", "Yes, and allow this exact command for this session", "Yes, allow everything in this project for this session", "No", "No, and tell the model why"];
const LONG = `Run: cat > index.html <<'EOF'\n${Array.from({ length: 200 }, (_, i) => `<p>line ${i}</p>`).join("\n")}\nEOF`;

/** Keys by the names Pi's key bindings use, so the test needs no terminal. */
const keys = { matches: (/** @type {string} */ data, /** @type {string} */ action) => data === action };

/** @param {Partial<{ title: string, warning: string, options: string[], rows: number }>} given */
function open({ title = LONG, warning, options = OPTIONS, rows = 24 } = {}) {
  /** @type {unknown[]} */
  const answers = [];
  const prompt = new ApprovalPrompt({ title, options, ...(warning ? { warning } : {}) }, () => rows, keys, (a) => answers.push(a));
  return { prompt, answers };
}

test("a long command never pushes the choices off the screen, short or in full", () => {
  for (const rows of [18, 24, 50]) {
    for (const width of [40, 80, 200]) {
      const { prompt } = open({ rows, warning: `This command reaches outside the project: ${"/tmp/x".repeat(80)}.` });
      for (const view of ["short", "full"]) {
        const lines = prompt.render(width);
        assert.ok(lines.length < rows, `${view} view: ${lines.length} lines in ${rows} rows`);
        assert.ok(lines.every((l) => visibleWidth(l) <= width), `${view} view fits ${width} columns`);
        const text = lines.join("\n");
        for (const option of OPTIONS) assert.ok(text.includes(option.slice(0, 30)), `${view} view at ${rows}x${width} shows "${option}"`);
        prompt.handleInput("v");
      }
    }
  }
});

test("the short view says how much is hidden, and the full view reaches every line", () => {
  const { prompt } = open();
  const short = prompt.render(80).join("\n");
  assert.match(short, /cat > index\.html/);
  assert.match(short, /… 19\d more lines \(v shows all\)/);
  assert.match(short, /EOF/, "the end of the command is shown too");

  prompt.handleInput("v");
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    for (const m of prompt.render(80).join("\n").matchAll(/line (\d+)</g)) seen.add(m[1]);
    prompt.handleInput(i % 2 ? " " : "tui.select.pageDown");
  }
  assert.equal(seen.size, 200);
  prompt.handleInput("b");
  assert.doesNotMatch(prompt.render(80).join("\n"), /line 199</);
});

test("one very long line counts as the lines it takes on screen", () => {
  const { prompt } = open({ title: `Run: node -e "${"x".repeat(9000)}"`, rows: 24 });
  assert.ok(prompt.render(80).length < 24);
});

test("a short command is shown whole, with nothing to expand", () => {
  const { prompt } = open({ title: "Run: make build" });
  const text = prompt.render(80).join("\n");
  assert.match(text, /Run: make build/);
  assert.doesNotMatch(text, /v show/);
});

test("arrows and Enter pick an option; Esc denies", () => {
  const { prompt, answers } = open();
  prompt.handleInput("tui.select.up");
  prompt.handleInput("tui.select.down");
  prompt.handleInput("tui.select.confirm");
  prompt.handleInput("tui.select.cancel");
  prompt.handleInput("\x03"); // Ctrl+C
  assert.deepEqual(answers, [{ pick: OPTIONS[1] }, "deny", "interrupt"]);
});

test("Esc denies one action; Ctrl+C stops the run, also while saying why", async () => {
  /** @type {Record<string, any>} */
  const handlers = {};
  permissions(/** @type {any} */ ({ on: (/** @type {string} */ name, /** @type {unknown} */ fn) => (handlers[name] = fn), registerCommand() {} }));
  /** @param {unknown} answer @param {{ typed?: string, key?: string }} [why] */
  const run = async (answer, why = {}) => {
    const controller = new AbortController();
    let asked = 0;
    /** @type {(data: string) => unknown} */
    let listener = () => undefined;
    const ctx = {
      cwd: process.cwd(),
      hasUI: true,
      mode: "tui",
      signal: controller.signal,
      abort: () => controller.abort(),
      ui: {
        custom: async () => (asked++, answer),
        onTerminalInput: (/** @type {typeof listener} */ fn) => ((listener = fn), () => {}),
        input: async () => (why.key && listener(why.key), why.typed),
      },
    };
    const call = () => handlers.tool_call({ toolName: "bash", input: { command: "make build" } }, ctx);
    const [first] = await Promise.all([call(), call()]);
    return { reason: first?.reason, stopped: controller.signal.aborted, asked };
  };

  const esc = await run("deny");
  assert.match(esc.reason, /denied this action.*another way/);
  assert.deepEqual([esc.stopped, esc.asked], [false, 2]);

  const stop = await run("interrupt");
  assert.doesNotMatch(stop.reason, /another way/);
  assert.deepEqual([stop.stopped, stop.asked], [true, 1], "the second call is not asked about");

  const NO_WHY = { pick: "No, and tell the model why" };
  assert.equal((await run(NO_WHY, { key: "\x03" })).stopped, true);
  const told = await run(NO_WHY, { typed: "interrupt" });
  assert.equal(told.stopped, false);
  assert.match(told.reason, /said: "interrupt"/);
});

test("control characters are shown, not sent to the terminal", () => {
  assert.equal(printable("ls\u001b[2Jrm\r\n\tx\u202e"), "ls\\x1b[2Jrm\n  x\\x202e");
});
