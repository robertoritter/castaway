// When a request ends, shows where its time went and records it in the session file, as a
// "castaway-time" entry the model never sees.

import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describeTimes, RequestClock, type Times } from "./clock.ts";

const ENTRY = "castaway-time";

export default function timing(pi: ExtensionAPI): void {
  const clock = new RequestClock();
  const now = () => performance.now();

  pi.registerEntryRenderer<Times>(ENTRY, (entry, _options, theme) => (entry.data ? new Text(theme.fg("dim", describeTimes(entry.data)), 1, 0) : undefined));

  // Work Castaway asks for within the same request (a fix after a failed check) adds to it.
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") clock.begin(now());
    return undefined;
  });
  pi.on("turn_start", () => clock.modelStarted(now()));
  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") clock.modelEnded(now());
    return undefined;
  });
  pi.on("tool_execution_end", (event) => clock.toolEnded(now(), event.durationMs));
  pi.on("ui_prompt_start", () => clock.waitStarted(now()));
  pi.on("ui_prompt_end", () => clock.waitEnded(now()));

  pi.on("agent_settled", () => {
    const times = clock.read(now());
    if (!times) return;
    const rounded = Object.fromEntries(Object.entries(times).map(([key, ms]) => [key, Math.round(ms)])) as unknown as Times;
    pi.appendEntry<Times>(ENTRY, rounded);
  });
}
