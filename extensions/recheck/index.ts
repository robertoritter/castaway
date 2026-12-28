// Checked work is finished work: when the model repeats a check that already passed and no
// file changed since, the result says so and asks for the final answer. The command still
// runs; nothing is refused. CASTAWAY_NO_RECHECK_NOTE=1 turns it off.

import { homedir } from "node:os";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectRoot } from "../instructions/select.ts";
import { fingerprint, Rechecks, repeatNote } from "./recheck.ts";

export default function recheck(pi: ExtensionAPI): void {
  if (process.env.CASTAWAY_NO_RECHECK_NOTE === "1") return;
  const rechecks = new Rechecks();

  // The user may well ask to check again.
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") rechecks.reset();
    return undefined;
  });

  pi.on("tool_result", (event, ctx) => {
    if (event.toolName === "edit" || event.toolName === "write") {
      if (!event.isError) rechecks.reset();
      return undefined;
    }
    if (event.toolName !== "bash") return undefined;
    const command = (event.input as { command?: unknown }).command;
    const root = projectRoot(ctx.cwd, homedir());
    if (typeof command !== "string" || root === resolve(homedir())) return undefined;
    const passed = rechecks.ran(command, event.isError, fingerprint(root));
    return passed === undefined ? undefined : { content: [...event.content, { type: "text" as const, text: repeatNote(passed) }] };
  });
}
