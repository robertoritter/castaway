// What the approval question looks like in the terminal: a shortened preview of the command,
// a key that shows all of it, and the choices, which always fit on the screen. Pi's own
// selector prints its title whole, so a long command pushed the choices out of view.

import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export interface Question {
  title: string;
  warning?: string;
  options: string[];
}

/** The option picked; "deny" for Esc (this action only); "interrupt" for Ctrl+C (the whole run). */
export type Answer = { pick: string } | "deny" | "interrupt";

/** Lines of the command shown before "show all": the first ones, and the last ones after the gap. */
const HEAD = 6;
const TAIL = 2;
/** Rows left for what Pi draws below the question (site line and footer) and the line above it. */
const RESERVED = 6;
const MAX_WARNING = 3;

export interface Paint {
  title(text: string): string;
  text(text: string): string;
  warning(text: string): string;
  selected(text: string): string;
  dim(text: string): string;
}

const PLAIN: Paint = { title: (s) => s, text: (s) => s, warning: (s) => s, selected: (s) => s, dim: (s) => s };

/** The text as it can be shown: a control character could move the cursor and hide part of a command. */
export function printable(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

const wrap = (text: string, width: number): string[] => printable(text).split("\n").flatMap((line) => wrapTextWithAnsi(line, width));

/** The keys the question reads, so it follows the user's own key bindings. */
export interface Keys {
  matches(data: string, action: "tui.select.up" | "tui.select.down" | "tui.select.pageUp" | "tui.select.pageDown" | "tui.select.confirm" | "tui.select.cancel" | "app.tools.expand"): boolean;
}

export class ApprovalPrompt {
  private readonly question: Question;
  private readonly rows: () => number;
  private readonly keys: Keys;
  private readonly done: (answer: Answer) => void;
  private readonly paint: Paint;
  private selected = 0;
  private all = false;
  private top = 0;
  /** From the last render: how many lines the full view shows, and how far it can scroll. */
  private page = 1;
  private lastTop = 0;

  constructor(question: Question, rows: () => number, keys: Keys, done: (answer: Answer) => void, paint: Paint = PLAIN) {
    this.question = question;
    this.rows = rows;
    this.keys = keys;
    this.done = done;
    this.paint = paint;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const { paint, question } = this;
    const inner = Math.max(10, width - 2);
    const fit = (text: string): string => ` ${truncateToWidth(text, inner, "…")}`;
    const rule = paint.dim("─".repeat(Math.max(1, width)));

    const body = wrap(question.title, inner);
    const warning = question.warning ? wrap(`⚠ ${question.warning}`, inner) : [];
    if (warning.length > MAX_WARNING) warning.splice(MAX_WARNING - 1, warning.length, `${warning[MAX_WARNING - 1]?.slice(0, inner - 1) ?? ""}…`);
    const options = question.options.map((option, i) => (i === this.selected ? paint.selected(fit(`→ ${option}`)) : paint.text(fit(`  ${option}`))));

    // Rules, the hint, and a blank line on each side of the options; the rest goes to the command.
    const room = Math.max(1, this.rows() - RESERVED - options.length - warning.length - 5);
    const short = Math.min(room, HEAD + TAIL + 1);
    const cut = body.length > short;
    if (!cut) this.all = false;

    let shown: string[];
    if (!cut) shown = body.map((line) => paint.title(` ${line}`));
    else if (this.all) {
      this.page = Math.max(1, room - 1);
      this.lastTop = Math.max(0, body.length - this.page);
      this.top = Math.min(this.top, this.lastTop);
      const end = Math.min(body.length, this.top + this.page);
      shown = body.slice(this.top, end).map((line) => paint.title(` ${line}`));
      if (room > 1) shown.push(paint.dim(fit(`lines ${this.top + 1}-${end} of ${body.length}`)));
    } else {
      const tail = short >= 5 ? TAIL : 0;
      const head = Math.max(0, short - tail - 1);
      shown = [
        ...body.slice(0, head).map((line) => paint.title(` ${line}`)),
        paint.dim(fit(`… ${body.length - head - tail} more lines (v shows all)`)),
        ...body.slice(body.length - tail).map((line) => paint.title(` ${line}`)),
      ];
    }

    const view = !cut ? "" : this.all ? "space/b scroll · v short view · " : "v show all · ";
    return [
      rule,
      ...shown,
      ...warning.map((line) => paint.warning(` ${line}`)),
      "",
      ...options,
      "",
      paint.dim(fit(`↑↓ enter choose · ${view}esc deny · ctrl+c stop the agent`)),
      rule,
    ];
  }

  handleInput(data: string): void {
    const { keys, question } = this;
    // Pi's "cancel" covers both keys; here they mean different things.
    if (matchesKey(data, "ctrl+c")) return this.done("interrupt");
    if (keys.matches(data, "tui.select.cancel")) return this.done("deny");
    if (keys.matches(data, "tui.select.confirm") || data === "\n") {
      const pick = question.options[this.selected];
      if (pick !== undefined) this.done({ pick });
    } else if (keys.matches(data, "tui.select.up") || data === "k") this.selected = Math.max(0, this.selected - 1);
    else if (keys.matches(data, "tui.select.down") || data === "j") this.selected = Math.min(question.options.length - 1, this.selected + 1);
    else if (data === "v" || keys.matches(data, "app.tools.expand")) {
      this.all = !this.all;
      this.top = 0;
      // Pi's full-screen view takes PgUp and PgDn for the transcript, so space and b scroll too.
    } else if (this.all && (data === " " || keys.matches(data, "tui.select.pageDown"))) this.top = Math.min(this.lastTop, this.top + this.page);
    else if (this.all && (data === "b" || keys.matches(data, "tui.select.pageUp"))) this.top = Math.max(0, this.top - this.page);
  }
}
