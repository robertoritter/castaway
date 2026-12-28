// Where the time of a request went: the model, the tools, and the wait for the user's answers.
// Pure: no Pi imports. Times are in milliseconds.

export interface Times {
  total: number;
  model: number;
  tools: number;
  /** Questions on screen while the request ran: approvals and the like. */
  waiting: number;
  /** What is left: Castaway's own checks and the time between steps. */
  other: number;
}

type Span = [from: number, to: number];

/** Time covered by the spans, counting once what overlaps (tools may run side by side). */
export function covered(spans: readonly Span[]): number {
  let sum = 0;
  let end = Number.NEGATIVE_INFINITY;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    sum += to - Math.max(from, end);
    end = to;
  }
  return sum;
}

export class RequestClock {
  private start: number | undefined;
  private modelSince: number | undefined;
  private waitingSince: number | undefined;
  private spans: Record<"model" | "tools" | "waiting", Span[]> = { model: [], tools: [], waiting: [] };

  begin(now: number): void {
    this.start = now;
    this.modelSince = undefined;
    this.waitingSince = undefined;
    this.spans = { model: [], tools: [], waiting: [] };
  }

  modelStarted(now: number): void {
    this.modelSince = now;
  }

  modelEnded(now: number): void {
    if (this.modelSince !== undefined) this.spans.model.push([this.modelSince, now]);
    this.modelSince = undefined;
  }

  /** `ms` is how long the tool itself ran, without the approval before it. */
  toolEnded(now: number, ms: number | undefined): void {
    if (ms !== undefined) this.spans.tools.push([now - ms, now]);
  }

  waitStarted(now: number): void {
    this.waitingSince ??= now;
  }

  waitEnded(now: number): void {
    if (this.waitingSince !== undefined) this.spans.waiting.push([this.waitingSince, now]);
    this.waitingSince = undefined;
  }

  /** The times so far; undefined when no request began or the model was never asked. */
  read(now: number): Times | undefined {
    if (this.start === undefined || this.spans.model.length === 0) return undefined;
    const { model, tools, waiting } = this.spans;
    const all = [...model, ...tools, ...waiting];
    const total = now - this.start;
    return { total, model: covered(model), tools: covered(tools), waiting: covered(waiting), other: Math.max(0, total - covered(all)) };
  }
}

export function duration(ms: number): string {
  if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function describeTimes(t: Times): string {
  const parts = [`model ${duration(t.model)}`, `tools ${duration(t.tools)}`, `waiting for you ${duration(t.waiting)}`];
  if (t.other >= 1000) parts.push(`other ${duration(t.other)}`);
  return `Time ${duration(t.total)}: ${parts.join(" · ")}`;
}
