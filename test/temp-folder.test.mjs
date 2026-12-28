// The temporary folder allowed for a session. Commands are judged, never run; the only files
// made or removed are in folders this test creates.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import permissions from "../extensions/permissions/index.ts";
import { Grants, needsApproval } from "../extensions/permissions/policy.ts";
import { tempFolders } from "../extensions/permissions/temp.ts";

const windows = process.platform === "win32";
const base = mkdtempSync(join(tmpdir(), "castaway-temp-"));
const root = join(base, "project");
mkdirSync(root);
// Another program's file and a link to the home folder, both there before the grant.
const old = join(base, "old.txt");
writeFileSync(old, "x");
const link = join(tmpdir(), `castaway-link-${basename(base)}`);
if (!windows) symlinkSync(homedir(), link);
after(() => {
  rmSync(link, { force: true });
  rmSync(base, { recursive: true, force: true });
});

const fresh = `castaway-new-${basename(base)}`;
const T = tmpdir();

function granted() {
  const g = new Grants();
  g.all = true;
  g.temps = tempFolders();
  return g;
}
const bash = (/** @type {string} */ command, g = granted()) => needsApproval("bash", { command }, root, g);

test("with the temporary folder allowed, scratch files there no longer ask", { skip: windows }, () => {
  for (const c of [
    `cat > /tmp/${fresh}.js <<'EOF'\nconsole.log(1)\nEOF\nnode /tmp/${fresh}.js`,
    `node --check /tmp/${fresh}.js && echo OK`,
    `node ${T}/${fresh}.js 2>&1 | tail -1`,
    `cp index.html /tmp/`,
    `cd /tmp && node ${fresh}.js`,
    `sh -c 'echo x > /tmp/${fresh}'`,
    `rm -f /tmp/${fresh}.js`,
    `rm -rf $TMPDIR/${fresh}`,
    `cat ${old}`,
  ]) assert.equal(bash(c).ask, false, c);
  assert.equal(needsApproval("write", { path: join(T, fresh), content: "" }, root, granted()).ask, false);
  assert.equal(needsApproval("read", { path: old }, root, granted()).ask, false);
});

test("the rest outside the project still asks, with the temporary folder allowed", { skip: windows }, () => {
  for (const c of [
    "rm -rf ~/other",
    "rm -rf /etc/x",
    `cp /tmp/${fresh} ~/x`,
    `cat /tmp/../etc/hosts`,
    `cat ${link}/.ssh/id_rsa`,
    `echo x > ${link}/x`,
    // The folder itself, a wildcard, and what other programs left there.
    "rm -rf /tmp",
    "rm -rf /tmp/",
    "rm -rf /tmp/*",
    `rm -rf ${T}/${basename(base)}`,
    `mv ${T}/${basename(base)}/old.txt .`,
    "cd /tmp && rm -rf *",
    "find /tmp -delete",
    `ls /tmp | xargs rm -rf ${T}/${basename(base)}`,
    `sh -c 'rm -rf /tmp'`,
    "chmod -R 777 /tmp",
  ]) {
    const need = bash(c);
    assert.ok(need.ask && need.kind === "outside", c);
    assert.equal(need.temps, undefined, `nothing to allow: ${c}`);
  }
  assert.ok(needsApproval("write", { path: `${link}/x`, content: "" }, root, granted()).ask);
  assert.ok(bash(`curl -o /tmp/${fresh} https://example.com`).ask, "a download still asks");
});

test("without 'everything in this project', a command in the temporary folder asks as any other", { skip: windows }, () => {
  const g = granted();
  g.all = false;
  assert.equal(bash(`cat /tmp/${fresh}.log`, g).ask, false, "reading is as free as in the project");
  const need = bash(`node /tmp/${fresh}.js`, g);
  assert.ok(need.ask && need.kind === "command");
});

test("the question offers the folder only when it is all that is outside, and /permissions reset forgets it", { skip: windows }, async () => {
  /** @type {Record<string, any>} */
  const handlers = {};
  /** @type {Record<string, any>} */
  const commands = {};
  permissions(/** @type {any} */ ({ on: (/** @type {string} */ name, /** @type {unknown} */ fn) => (handlers[name] = fn), registerCommand: (/** @type {string} */ name, /** @type {unknown} */ c) => (commands[name] = c) }));
  /** @type {string[][]} */
  const asked = [];
  /** @type {string[]} */
  const answers = [];
  const ui = { select: async (/** @type {string} */ _t, /** @type {string[]} */ options) => (asked.push(options), answers.shift()), notify() {} };
  const call = (/** @type {string} */ command) => handlers.tool_call({ toolName: "bash", input: { command } }, { cwd: root, hasUI: true, ui });

  answers.push("No", "Yes, allow everything in this project and in /tmp for this session", "No", "No");
  await call(`node /tmp/${fresh}.js > ~/x`);
  assert.ok(!asked[0]?.some((o) => o.includes("/tmp")), "home is outside too");
  assert.equal(await call(`node /tmp/${fresh}.js`), undefined);
  assert.ok(asked[1]?.includes("Yes, and allow files in /tmp for this session"));
  assert.equal(await call(`node /tmp/${fresh}.js --again`), undefined);
  assert.equal(asked.length, 2, "the second command does not ask");
  assert.equal((await call("rm -rf ~/x")).block, true);

  await commands.permissions.handler("reset", { ui });
  assert.equal((await call(`node /tmp/${fresh}.js`)).block, true);
  assert.equal(asked.length, 4);
});
