// A tool call cut by the token limit: Pi still refuses to run it, and the model is told to
// work in parts instead of sending the same call again (see advice.ts).

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { cutOffAdvice } from "./advice.ts";

export default function cutOff(pi: ExtensionAPI): void {
  // Pi reports these calls without a tool_result event; the finished message is where they pass.
  pi.on("message_end", (event) => {
    const { message } = event;
    if (message.role !== "toolResult" || !message.isError) return undefined;
    const text = message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    const advice = cutOffAdvice(message.toolName, text);
    return advice ? { message: { ...message, content: [{ type: "text" as const, text: advice }] } } : undefined;
  });
}
