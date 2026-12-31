// Stops a model that goes round the same few commands (A, B, A, B, ...) with nothing changing.
// The breaker only sees the same call in a row; this one remembers every command since the last
// sign of progress: a changed file, a new command that does something, or a different result.

import { parseScript } from "../permissions/outside.ts";

export const MAX_SAME = 2;
/** Refused this many times with no progress, the model is not going to stop by itself. */
export const MAX_REFUSALS = 5;

const LOOKS = /^(ls|cat|head|tail|wc|grep|rg|file|stat|diff|cmp|du|tree|which|nl|cut|uniq|tr|echo|printf|pwd|cd|date|true|git (status|log|diff|show|rev-parse))(\s|$)/;
/** Waiting is a reason to look again. */
const WAITS = /(^|[\s;&|(])(sleep|wait)(\s|$)/;

/** Only shows something, whatever the text it prints: a new one is not progress. */
export function onlyLooks(command: string, depth = 0): boolean {
  const { commands, nested } = parseScript(command);
  return (
    depth < 5 &&
    commands.every(({ words }) => {
      if (words.some((w) => w.redirect && !w.text.startsWith("/dev/"))) return false;
      const text = words.filter((w) => !w.redirect).map((w) => w.text).join(" ");
      return text === "" || LOOKS.test(text);
    }) &&
    nested.every((inner) => onlyLooks(inner, depth + 1))
  );
}

export class Repeats {
  private files: string | undefined;
  private refusals = 0;
  private readonly seen = new Map<string, { count: number; output: string }>();

  reset(): void {
    this.files = undefined;
    this.progress();
  }

  private progress(): void {
    this.refusals = 0;
    this.seen.clear();
  }

  /** Before a command runs: how many times it was refused in a row when it must not run, or 0. `files` is only called when needed. */
  check(command: string, files: () => string | undefined): number {
    if (WAITS.test(command)) this.progress();
    const known = this.seen.get(command);
    if (!known) {
      if (!onlyLooks(command)) this.progress();
      return 0;
    }
    if (known.count < MAX_SAME) return 0;
    const now = files();
    if (now === undefined || now !== this.files) {
      this.files = now;
      this.progress();
      return 0;
    }
    return ++this.refusals;
  }

  /** After a command ran, with its output and the state of the files it left. */
  ran(command: string, output: string, files: string | undefined): void {
    if (files === undefined) return this.reset();
    if (files !== this.files) this.progress();
    this.files = files;
    // Times and durations differ in every run and are not news.
    const plain = output.replace(/\d+/g, "0");
    const known = this.seen.get(command);
    if (known?.output === plain) {
      known.count++;
      return;
    }
    if (known) this.progress();
    this.seen.set(command, { count: 1, output: plain });
  }
}

export const REPEAT_REASON =
  `You already ran this exact command ${MAX_SAME} times with the same result, and no project file changed since. ` +
  "Running it again will not change anything. If the work is complete, give your final answer now, as text and without a tool call. If not, do the next step that is missing.";
