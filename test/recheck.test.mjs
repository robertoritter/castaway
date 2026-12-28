import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import recheck from "../extensions/recheck/index.ts";
import { fingerprint, Rechecks } from "../extensions/recheck/recheck.ts";

const SMOKE = "cat > /tmp/smoke.js <<'EOF'\nrequire('/tmp/city.js')\nEOF\nnode /tmp/smoke.js";

test("the recorded session: the first repeated check is pointed out", () => {
  const r = new Rechecks();
  r.ran("python3 fix.py\nnode --check /tmp/city.js && echo SYNTAX_OK; grep -c x index.html", false, "v1");
  assert.equal(r.ran(SMOKE, false, "v1"), undefined);
  assert.equal(r.ran("wc -l index.html; ls -la index.html", false, "v1"), undefined, "a first look is not a repeat");
  assert.equal(r.ran('ls -la index.html && grep -c "PART" index.html; tail -3 index.html', false, "v1"), "node /tmp/smoke.js");
  assert.equal(r.ran("node /tmp/smoke.js 2>&1 | tail -1", false, "v1"), "node /tmp/smoke.js");
});

test("different checks in a row are not repeats", () => {
  const r = new Rechecks();
  for (const c of ["npm run typecheck", "npm test", "npm run lint", "git status"]) assert.equal(r.ran(c, false, "v1"), undefined, c);
  assert.equal(r.ran("npm test", false, "v1"), "npm run lint");
});

test("a change, a failure or a new request starts over", () => {
  const r = new Rechecks();
  r.ran("npm test", false, "v1");
  assert.equal(r.ran("npm test", false, "v2"), undefined, "files changed");
  assert.equal(r.ran("npm test", true, "v2"), undefined, "it failed");
  assert.equal(r.ran("npm test", false, "v2"), undefined, "the first pass after a failure");
  assert.ok(r.ran("npm test", false, "v2"));
  r.reset();
  assert.equal(r.ran("npm test", false, "v2"), undefined);
  assert.equal(r.ran("npm test", false, undefined), undefined, "too many files to tell");
});

test("a check whose exit code is hidden does not count as passed", () => {
  for (const c of ["npm test | tail -5", "npm test; echo done; ls", "npm test || true"]) {
    const r = new Rechecks();
    r.ran(c, false, "v1");
    assert.equal(r.ran(c, false, "v1"), undefined, c);
  }
});

test("a scratch script written again is a new check", () => {
  const r = new Rechecks();
  r.ran(SMOKE, false, "v1");
  assert.equal(r.ran("cat > /tmp/smoke.js <<'EOF'\nother()\nEOF", false, "v1"), undefined);
  assert.equal(r.ran("node /tmp/smoke.js", false, "v1"), undefined);
  assert.ok(r.ran("node /tmp/smoke.js", false, "v1"));
});

test("the extension adds the note to the result, keeps the output, and stops after an edit", () => {
  const root = mkdtempSync(join(tmpdir(), "castaway-recheck-"));
  try {
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "a.js"), "1");
    /** @type {Record<string, any>} */
    const handlers = {};
    recheck(/** @type {any} */ ({ on: (/** @type {string} */ name, /** @type {unknown} */ fn) => (handlers[name] = fn) }));
    const run = (/** @type {string} */ command) => handlers.tool_result({ toolName: "bash", input: { command }, isError: false, content: [{ type: "text", text: "ok" }] }, { cwd: root });
    handlers.before_agent_start({ messageType: "user" });
    assert.equal(run("node --check a.js"), undefined);
    const again = run("node --check a.js");
    assert.equal(again.content[0].text, "ok");
    assert.match(again.content[1].text, /no project file changed since "node --check a\.js" passed.*give your final answer now/);

    writeFileSync(join(root, "a.js"), "22");
    assert.equal(run("node --check a.js"), undefined, "changed by a command or by the user");
    handlers.tool_result({ toolName: "edit", input: {}, isError: false, content: [] }, { cwd: root });
    assert.equal(run("node --check a.js"), undefined, "changed by an edit");
    handlers.before_agent_start({ messageType: "user" });
    assert.equal(run("node --check a.js"), undefined, "the user asked again");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the state of the files ignores what tests leave behind", () => {
  const root = mkdtempSync(join(tmpdir(), "castaway-files-"));
  try {
    writeFileSync(join(root, "a.js"), "1");
    const before = fingerprint(root);
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "x"), "1");
    assert.equal(fingerprint(root), before);
    writeFileSync(join(root, "b.js"), "1");
    assert.notEqual(fingerprint(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
