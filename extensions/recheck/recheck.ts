// Tells when a command only repeats checks that already passed on the same files.

import { createHash } from "node:crypto";
import { type Dirent, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseScript } from "../permissions/outside.ts";

/** Commands whose success says the work holds: tests, builds, type and syntax checks, a script that ran. */
const CHECK = [
  /^node (--check|-c|--test)\b/,
  /^(node|python3?|deno run|bun|tsx) (?!-)\S+\.[cm]?(js|ts|py)\b/,
  /^python3? -m (pytest|unittest|py_compile|compileall|mypy)\b/,
  /^(ba|z)?sh -n /,
  /^(npm|pnpm|yarn|bun)( run)? (test|lint|check|typecheck|type-check|build)\b/,
  /^(npx |pnpm |yarn )?(tsc|eslint|jest|vitest|mocha|biome|prettier --check)\b/,
  /^(pytest|mypy|ruff check)\b/,
  /^(cargo (test|check|clippy|build)|go (test|vet|build)|make (test|check|lint|build))\b/,
];
/** Commands that only look. */
const LOOKS = /^(ls|cat|head|tail|wc|grep|rg|file|stat|diff|cmp|du|md5|md5sum|shasum|sha256sum|find)\b/;
const ACTS = /^find\b.*\s-(exec|execdir|delete|ok|okdir|fprint|fls)/;
/** Said between the commands that matter. */
const FILLER = /^(echo|printf|true|:|cd|pwd)\b/;

interface Step {
  key: string;
  kind: "check" | "look" | "other";
  /** The whole command fails when this step fails. */
  decides: boolean;
  /** Files it names. */
  names: string[];
}

/** The commands in a script that matter here, in order. */
function stepsOf(command: string): Step[] {
  const { commands } = parseScript(command);
  const steps: Step[] = [];
  commands.forEach(({ words, next, input }, i) => {
    const writes = words.some((w) => w.redirect && !/^\/dev\//.test(w.text));
    const text = words.filter((w) => !w.redirect).map((w) => w.text).join(" ").replace(/^(CI=\S+ )/, "").replace(/^\S*\/(?=[^/ ]+( |$))/, "");
    if (text === "" || (FILLER.test(text) && !writes)) return;
    // A filter that reads another command's output is part of that command.
    if (i > 0 && commands[i - 1]?.next === "|" && LOOKS.test(text) && !writes) return;
    const acts = writes || ACTS.test(text);
    const kind = acts ? "other" : CHECK.some((re) => re.test(text)) ? "check" : LOOKS.test(text) ? "look" : "other";
    const decides = commands.slice(i).every((c, k, rest) => c.next === "&&" || k === rest.length - 1);
    steps.push({ key: [text, ...input].join("\n"), kind, decides: decides && next !== "|", names: words.map((w) => w.text).filter((w) => /^[^\s-]\S*[./]\S+$/.test(w)) });
  });
  return steps;
}

const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".castaway", "coverage", "dist", "build", "target", ".next", ".DS_Store"]);
const MAX_FILES = 4000;

/** The state of the project's files (names, sizes, times); undefined when there are too many to look at. */
export function fingerprint(root: string): string | undefined {
  const hash = createHash("sha256");
  let count = 0;
  const walk = (dir: string): boolean => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SKIP.has(entry.name)) continue;
      if (++count > MAX_FILES) return false;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        hash.update(`${path}/\n`);
        if (!walk(path)) return false;
        continue;
      }
      try {
        const { size, mtimeMs } = statSync(path);
        hash.update(`${path}\0${size}\0${mtimeMs}\n`);
      } catch {
        hash.update(`${path}\0gone\n`);
      }
    }
    return true;
  };
  return walk(root) ? hash.digest("hex") : undefined;
}

export class Rechecks {
  private files: string | undefined;
  private passed: string | undefined;
  private readonly seen = new Set<string>();

  /** A new request, or a change made outside the project's folder: what was checked no longer counts. */
  reset(): void {
    this.files = undefined;
    this.passed = undefined;
    this.seen.clear();
  }

  /**
   * Records a command that ran, with the state of the files after it. Returns the check that had
   * already passed when this command only repeated what was known, or undefined.
   */
  ran(command: string, failed: boolean, files: string | undefined): string | undefined {
    if (files === undefined) return void this.reset();
    const changed = files !== this.files;
    if (changed || failed) this.reset();
    this.files = files;
    if (failed) return undefined;

    let steps = stepsOf(command);
    const quiet = steps.length > 0 && steps.every((s) => s.kind !== "other");
    const before = this.passed;
    const repeats = before !== undefined && quiet && steps.some((s) => this.seen.has(s.key));
    // When this command changed the files, only what ran after its last change says something about them.
    if (changed) steps = steps.slice(steps.findLastIndex((s) => s.kind === "other") + 1);
    for (const step of steps) {
      if (step.kind !== "other") this.seen.add(step.key);
      // A scratch script written again is a new check, although no project file changed.
      else for (const key of this.seen) if (step.names.some((name) => key.includes(name))) this.seen.delete(key);
      if (step.kind === "check" && step.decides) this.passed = step.key.split("\n", 1)[0];
    }
    return repeats ? before : undefined;
  }
}

export function repeatNote(passed: string): string {
  const name = passed.length > 80 ? `${passed.slice(0, 79)}…` : passed;
  return (
    `Note: no project file changed since "${name}" passed, and this repeats a check already made. ` +
    "The user has not sent the request again; it is still the same one. If the work is complete, do not check it again: give your final answer now."
  );
}
