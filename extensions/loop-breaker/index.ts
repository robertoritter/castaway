// Three ways out of a loop:
// - the third identical tool call in a row is blocked, and the model is told to change course;
// - reasoning or text that repeats itself while it streams is stopped, and the model is
//   asked to decide and act (at most twice per request);
// - a command that already gave the same result twice, with no progress since, is blocked even
//   when others ran in between, and the run is stopped if the model insists (see repeats.ts).
// CASTAWAY_NO_WATCHDOG=1 turns the last two off.

import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectRoot } from "../instructions/select.ts";
import { fingerprint } from "../recheck/recheck.ts";
import { LoopBreaker } from "./breaker.ts";
import { LoopWatch } from "./reasoning.ts";
import { MAX_REFUSALS, REPEAT_REASON, Repeats } from "./repeats.ts";

const MAX_NUDGES = 2;
const NUDGE =
  "Your reasoning was repeating itself, so it was stopped. Do not deliberate further. Decide now and act: make the next tool call, or give your answer.";

export default function loopBreaker(pi: ExtensionAPI): void {
  const breaker = new LoopBreaker();
  const repeats = new Repeats();
  const watch = new LoopWatch();
  const watchdog = process.env.CASTAWAY_NO_WATCHDOG !== "1";
  let nudges = 0;
  /** A loop was just stopped: nudge the model once the interrupted run has settled. */
  let stopped = false;

  // A new request from the user starts fresh.
  pi.on("before_agent_start", (event) => {
    breaker.reset();
    if (event.messageType === "user") {
      nudges = 0;
      repeats.reset();
    }
    return undefined;
  });
  const filesOf = (cwd: string): string | undefined => {
    const root = projectRoot(cwd, homedir());
    return root === homedir() ? undefined : fingerprint(root);
  };
  pi.on("tool_call", (event, ctx) => {
    const reason = breaker.check(event.toolName, event.input);
    if (reason) return { block: true, reason };
    const command = (event.input as { command?: unknown }).command;
    if (!watchdog || event.toolName !== "bash" || typeof command !== "string") return undefined;
    const refused = repeats.check(command, () => filesOf(ctx.cwd));
    if (refused === 0) return undefined;
    if (refused >= MAX_REFUSALS) {
      ctx.abort();
      if (ctx.hasUI) ctx.ui.notify("The model kept running the same commands with nothing changing, so it was stopped. Its work is kept; send a message to continue.", "warning");
    }
    return { block: true, reason: REPEAT_REASON };
  });

  if (!watchdog) return;
  pi.on("tool_result", (event, ctx) => {
    if ((event.toolName === "edit" || event.toolName === "write") && !event.isError) repeats.reset();
    const command = (event.input as { command?: unknown }).command;
    if (event.toolName !== "bash" || typeof command !== "string") return undefined;
    const output = event.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    // A refused call never ran.
    if (output !== REPEAT_REASON) repeats.ran(command, output, filesOf(ctx.cwd));
    return undefined;
  });
  pi.on("message_update", (event, ctx) => {
    const update = event.assistantMessageEvent;
    if (update.type === "thinking_start" || update.type === "text_start") watch.reset();
    if (update.type !== "thinking_delta" && update.type !== "text_delta") return;
    if (stopped || !watch.feed(update.delta)) return;
    watch.reset();
    stopped = true;
    ctx.abort();
  });

  pi.on("agent_settled", (_event, ctx) => {
    if (!stopped) return;
    stopped = false;
    if (nudges >= MAX_NUDGES) {
      if (ctx.hasUI) ctx.ui.notify("The model kept repeating itself and was stopped. Try rephrasing the request, or a lower thinking level.", "warning");
      return;
    }
    nudges++;
    if (ctx.hasUI) ctx.ui.notify("The model was repeating itself; stopped it and asked it to decide.", "info");
    pi.sendMessage({ customType: "castaway-watchdog", content: NUDGE, display: false }, { triggerTurn: true });
  });
}
