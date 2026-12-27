// Commands that reach outside the project ask whatever was allowed before. Nothing here runs a command.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import permissions from "../extensions/permissions/index.ts";
import { commandFamily, Grants, isSafeCommand, needsApproval } from "../extensions/permissions/policy.ts";

let base = "", root = "", out = "", skill = "";
const windows = process.platform === "win32";
/** @param {string} path */
const sh = (path) => path.replaceAll("\\", "/");

before(() => {
  base = mkdtempSync(join(tmpdir(), "castaway-outside-"));
  root = join(base, "project");
  out = join(base, "sentinel");
  skill = join(base, "skill");
  for (const dir of [join(root, "src", "deep"), join(root, "my dir"), out, skill]) mkdirSync(dir, { recursive: true });
  for (const file of [join(root, "a.txt"), join(root, "src", "b.txt"), join(out, "keep.txt"), join(skill, "SKILL.md")]) writeFileSync(file, "x");
  symlinkSync(out, join(root, "link"), windows ? "junction" : "dir");
  if (!windows) symlinkSync(join(base, "not-there-yet"), join(root, "dangling"));
});
after(() => rmSync(base, { recursive: true, force: true }));

/** Everything the user could have allowed, including this exact command.
 * @param {string} command */
function check(command) {
  const g = new Grants();
  g.all = true;
  g.edits = true;
  for (const f of ["rm", "cat", "sh", commandFamily(command), command]) g.families.add(f);
  return needsApproval("bash", { command }, root, g, [skill]);
}

/** @param {string[]} commands */
function assertOutside(commands) {
  for (const c of commands) {
    const need = check(c);
    assert.ok(need.ask && need.kind === "outside", `should ask: ${c}`);
    assert.match(need.warning ?? "", /outside the project/, c);
    assert.equal(need.family, undefined, "nothing to remember");
  }
}

/** @param {string[]} commands */
function assertAllowed(commands) {
  for (const c of commands) assert.deepEqual(check(c), { ask: false }, c);
}

test("a path outside the project asks after every grant", () => {
  assertOutside([
    "rm -rf ../sentinel",
    `rm -rf ${sh(out)}`,
    `rm -rf "${sh(out)}"`,
    "rm -rf src/../../sentinel",
    "rm -rf './../sentinel'",
    "rm -rf ..",
    "rm -rf ../*",
    "rm -rf {src,../sentinel}",
    "cat ~/.ssh/id_rsa",
    "cat $HOME/.ssh/id_rsa",
    'cat "${HOME}/.ssh/id_rsa"',
    "ls ~root",
    "rm -rf $PWD/../sentinel",
    "rm -rf $TMPDIR/x",
    "python3 file:///etc/hosts",
    "../tool.sh",
    "~/tool.sh",
  ]);
});

test("every part of a command is judged", () => {
  assertOutside([
    "ls && rm -rf ../sentinel",
    "ls; rm -rf ../sentinel",
    "ls\nrm -rf ../sentinel",
    "ls & rm -rf ../sentinel",
    "false || rm -rf ../sentinel",
    "(rm -rf ../sentinel)",
    "if true; then rm -rf ../sentinel; fi",
    "echo $(rm -rf ../sentinel)",
    'echo "$(rm -rf ../sentinel)"',
    "echo `rm -rf ../sentinel`",
    "echo ../sentinel | xargs rm -rf",
    "bash -c 'rm -rf ../sentinel'",
    "env X=1 sh -c \"rm -rf ../sentinel\"",
    "eval 'rm -rf ../sentinel'",
    "bash <<'EOF'\nrm -rf ../sentinel\nEOF",
    "cat <<EOF\n$(rm -rf ../sentinel)\nEOF",
    "X=../sentinel; rm -rf $X",
  ]);
});

test("redirections and option values", () => {
  assertOutside([
    "echo x > ../x",
    "echo x >../x",
    "echo x >> ../x",
    "echo x >| ../x",
    "make 2> ../x",
    "make &> ../x",
    "wc -l < ../sentinel/keep.txt",
    "build --saida=../x",
    'build --out="../x"',
    "dd if=a.txt of=../x",
    "cc -I../include a.c",
    "tar -C .. -xf a.tar",
  ]);
});

test("links inside the project that lead outside", () => {
  assertOutside(["rm -rf link/keep.txt", "cat link/keep.txt", "echo x > link/new.txt", "rm -rf link/", "cp a.txt link", "cd link && rm keep.txt"]);
  if (!windows) assertOutside(["echo x > dangling", "rm link/../sentinel/keep.txt"]);
  assert.equal(isSafeCommand("cat link/keep.txt", root), false, "a link is not a way around the read-only list");
});

test("changing folder", () => {
  assertOutside([
    "cd .. && rm -rf sentinel",
    "cd && ls",
    "cd - && ls",
    "cd src && rm -rf ../../sentinel",
    "cd src; rm -rf ../sentinel", // the cd may have failed
    "cd src && ls; rm -rf ../sentinel",
  ]);
  assertAllowed(["cd src && rm ../a.txt", "cd src/deep && cat ../b.txt && rm ../../a.txt", "cd src && make"]);
});

test("work inside the project keeps the grants", () => {
  assertAllowed([
    "rm -rf src/deep",
    `rm -rf ${sh(root)}/src/deep`,
    "cat 'my dir/../a.txt'",
    "make > build.log 2>&1",
    "make > /dev/null 2>&1",
    "/usr/bin/env node app.mjs",
    ".venv/bin/python app.py",
    "git diff HEAD~1..HEAD -- src",
    "git checkout main..feature",
    "node -e \"console.log('../x')\"",
    "grep -rn \"/api/\" src",
    "sed -n '/foo/,/bar/p' a.txt",
    "awk -F/ '{print $1}' a.txt",
    "cut -d/ -f1 a.txt",
    "echo /api/users",
    "echo ok # see /etc/hosts",
    "cat > app.js <<'EOF'\n// a comment\nfetch('/api')\n/etc/hosts\nEOF",
    "find . -name '*.js'",
    "test 1 -gt 0 && make",
    "open http://localhost:3000/../x",
  ]);
});

test("an approved skill folder may be read, not changed", () => {
  const md = sh(join(skill, "SKILL.md"));
  assertAllowed([`cat ${md}`, `sed -n '1,40p' ${md}`, `cat ${md} > notes.md`]);
  assertOutside([`rm ${md}`, `echo x > ${md}`, `cat a.txt > ${md}`, `sed -i s/a/b/ ${md}`, `find ${sh(skill)} -delete`]);
});

test("a pattern is excused only when no such path exists", () => {
  assertOutside([`grep ${sh(out)} a.txt`, "grep -e x ../sentinel/keep.txt", "rg --files ../sentinel", "grep x ../sentinel/keep.txt"]);
});

test("a download outside the project shows both warnings", () => {
  const need = check("curl -o ../x https://example.com");
  assert.ok(need.ask && need.kind === "outside");
  assert.match(need.warning ?? "", /outside the project.*also downloads or installs/);
});

test("auto-approve blocks it, and the interactive question offers no way to remember", async () => {
  const saved = { dir: process.env.CASTAWAY_AGENT_DIR, auto: process.env.CASTAWAY_AUTO_APPROVE };
  process.env.CASTAWAY_AGENT_DIR = join(base, "agent");
  process.env.CASTAWAY_AUTO_APPROVE = "1";
  try {
    /** @type {Record<string, any>} */
    const handlers = {};
    permissions(/** @type {any} */ ({ on: (/** @type {string} */ name, /** @type {unknown} */ fn) => (handlers[name] = fn), registerCommand() {} }));
    const call = (/** @type {string} */ command, /** @type {object} */ ctx) => handlers.tool_call({ toolName: "bash", input: { command } }, { cwd: root, ...ctx });
    for (const c of ["rm -rf ../sentinel", "cat ~/.ssh/id_rsa", "echo x > ../x"]) {
      const result = await call(c, { hasUI: false });
      assert.equal(result?.block, true, c);
      assert.match(result.reason, /outside the project/);
    }
    assert.equal(await call("rm -rf src/deep", { hasUI: false }), undefined);

    /** @type {string[][]} */
    const asked = [];
    const answers = ["Yes, allow everything in this project for this session", "No"];
    const ui = { select: async (/** @type {string} */ _title, /** @type {string[]} */ options) => (asked.push(options), answers.shift()) };
    assert.equal(await call("make", { hasUI: true, ui }), undefined);
    assert.equal((await call("rm -rf ../sentinel", { hasUI: true, ui })).block, true);
    assert.deepEqual(asked[1], ["Yes", "No", "No, and tell the model why"]);
  } finally {
    for (const [key, value] of Object.entries({ CASTAWAY_AGENT_DIR: saved.dir, CASTAWAY_AUTO_APPROVE: saved.auto })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
