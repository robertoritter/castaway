// Permissions extension: asks before edits, writes, commands and access outside the project.
// Denials go back to the model as a reason, so it can change course instead of retrying.

import { homedir } from "node:os";
import { join } from "node:path";
import { matchesKey } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { projectRoot } from "../instructions/select.ts";
import { readableRoots, skillRoots } from "../shared/readable.ts";
import type { Need } from "./policy.ts";
import { Grants, needsApproval } from "./policy.ts";
import { ApprovalPrompt, type Answer } from "./prompt.ts";
import { loadRules, type ProjectRules, rulesPath, saveRules } from "./store.ts";

type Ask = Extract<Need, { ask: true }>;

const YES = "Yes";
const ALL = "Yes, allow everything in this project for this session";
const NO = "No";
const NO_WHY = "No, and tell the model why";

function sessionOption(need: Ask): string | undefined {
  if (need.warning || need.kind === "outside") return undefined;
  if (need.kind === "edit") return "Yes, and allow all edits for this session";
  if (need.family && need.exact) return "Yes, and allow this exact command for this session";
  if (need.family) return `Yes, and allow "${need.family} …" commands for this session`;
  return undefined;
}

/** "Always in this project": edits, or a kind of command. Never downloads, outside paths or exact one-offs. */
function projectOption(need: Ask): string | undefined {
  if (need.warning || need.kind === "outside") return undefined;
  if (need.kind === "edit") return "Yes, and always allow edits in this project";
  if (need.family && !need.exact) return `Yes, and always allow "${need.family} …" in this project`;
  return undefined;
}

const tempNames = (need: Ask): string => (need.temps ?? []).map((t) => t.name).join(" and ");

/** The temporary folder for this session; commands there still follow the project's own rules. */
function tempOption(need: Ask): string | undefined {
  return need.temps ? `Yes, and allow files in ${tempNames(need)} for this session` : undefined;
}

function tempAndAllOption(need: Ask, grants: Grants): string | undefined {
  return need.temps && !grants.all ? `Yes, allow everything in this project and in ${tempNames(need)} for this session` : undefined;
}

interface Remembered {
  rules: ProjectRules;
  file: string;
}

/** Asks in the terminal with choices that always fit; elsewhere (RPC) through the host's own dialog. */
async function choose(ctx: ExtensionContext, need: Ask, options: string[]): Promise<Answer> {
  if (ctx.mode !== "tui") {
    const answer = await ctx.ui.select(need.warning ? `${need.title}\n⚠ ${need.warning}` : need.title, options);
    return answer === undefined ? "deny" : { pick: answer };
  }
  const question = { title: need.title, options, ...(need.warning ? { warning: need.warning } : {}) };
  return ctx.ui.custom<Answer>(
    (tui, theme, keys, done) =>
      new ApprovalPrompt(question, () => tui.terminal.rows, keys, done, {
        title: (s) => theme.fg("accent", theme.bold(s)),
        text: (s) => theme.fg("text", s),
        warning: (s) => theme.fg("warning", s),
        selected: (s) => theme.fg("accent", s),
        dim: (s) => theme.fg("dim", s),
      }),
    { blocked: { kind: "permission", message: need.title.split("\n", 1)[0] ?? "" } },
  );
}

const INTERRUPTED = "The user interrupted the run.";

/** Stops the agent and gives the prompt back: the model is not asked for another way. */
function interrupt(ctx: ExtensionContext): { allowed: false; reason: string } {
  ctx.abort();
  return { allowed: false, reason: INTERRUPTED };
}

/** The reason for a "No", and whether Ctrl+C was pressed instead of an answer. */
async function askWhy(ctx: ExtensionContext): Promise<{ why: string; stop: boolean }> {
  let stop = false;
  // Pi's input closes the same way for Esc and Ctrl+C, so the key is watched here.
  const unwatch = ctx.mode === "tui" ? ctx.ui.onTerminalInput((data) => void (stop ||= matchesKey(data, "ctrl+c"))) : undefined;
  try {
    const why = (await ctx.ui.input("Why? (sent to the model)"))?.trim() ?? "";
    return { why, stop };
  } finally {
    unwatch?.();
  }
}

async function ask(
  ctx: ExtensionContext,
  need: Ask,
  grants: Grants,
  remembered: Remembered | undefined,
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  const session = sessionOption(need);
  const project = remembered ? projectOption(need) : undefined;
  const canAllowAll = !need.warning && need.kind !== "outside";
  const temp = tempOption(need);
  const tempAndAll = tempAndAllOption(need, grants);
  const options = [YES, ...(temp ? [temp] : []), ...(tempAndAll ? [tempAndAll] : []), ...(session ? [session] : []), ...(project ? [project] : []), ...(canAllowAll ? [ALL] : []), NO, NO_WHY];
  const reply = await choose(ctx, need, options);
  if (reply === "interrupt") return interrupt(ctx);
  const answer = reply === "deny" ? undefined : reply.pick;

  if (answer === YES) return { allowed: true };
  if (answer === ALL) {
    grants.all = true;
    return { allowed: true };
  }
  if (answer && need.temps && (answer === temp || answer === tempAndAll)) {
    grants.temps.push(...need.temps);
    if (answer === tempAndAll) grants.all = true;
    return { allowed: true };
  }
  if (answer && answer === project && remembered) {
    if (need.kind === "edit") {
      grants.edits = true;
      remembered.rules.edits = true;
    } else if (need.family) {
      grants.families.add(need.family);
      remembered.rules.commands.push(need.family);
    }
    saveRules(remembered.file, remembered.rules);
    return { allowed: true };
  }
  if (answer && answer === session) {
    if (need.kind === "edit") grants.edits = true;
    else if (need.family) grants.families.add(need.family);
    return { allowed: true };
  }
  if (answer === NO_WHY) {
    const { why, stop } = await askWhy(ctx);
    if (stop) return interrupt(ctx);
    if (why) {
      return {
        allowed: false,
        reason:
          `The user denied this exact action and said: "${why}". Do what they said: a different action that ` +
          "follows it is fine (it will be asked again). If their intent is unclear, ask them before choosing another way.",
      };
    }
  }
  return { allowed: false, reason: "The user denied this action. Do not retry it; take another way or ask the user." };
}

export default function permissions(pi: ExtensionAPI): void {
  const grants = new Grants();
  const autoApprove = process.env.CASTAWAY_AUTO_APPROVE === "1";
  // Pi may run several tool calls at once; questions wait in line, and each one is
  // re-checked when its turn comes, so an answer like "allow all edits" covers the rest.
  let queue: Promise<unknown> = Promise.resolve();
  let remembered: Remembered | undefined;

  function applyRemembered(): void {
    if (!remembered) return;
    if (remembered.rules.edits) grants.edits = true;
    for (const family of remembered.rules.commands) grants.families.add(family);
  }

  pi.on("session_start", (_event, ctx) => {
    const root = projectRoot(ctx.cwd, homedir());
    if (root === homedir()) return; // no project-wide rules for the home folder
    const agentDir = process.env.CASTAWAY_AGENT_DIR ?? join(homedir(), ".castaway");
    const file = rulesPath(agentDir, root);
    remembered = { file, rules: loadRules(file, root) };
    applyRemembered();
  });

  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as Record<string, unknown>;
    if (!needsApproval(event.toolName, input, ctx.cwd, grants, [...readableRoots()], [...skillRoots()]).ask) return undefined;

    if (!ctx.hasUI) {
      const need = needsApproval(event.toolName, input, ctx.cwd, grants, [...readableRoots()], [...skillRoots()]);
      // Non-interactive runs cannot ask. Allow only when the user opted in, and never outside the project.
      if (autoApprove && need.ask && need.kind !== "outside" && !need.warning) return undefined;
      if (autoApprove && need.ask && need.kind === "outside") {
        return { block: true, reason: "Not allowed without approval in non-interactive mode: it reaches outside the project. Do not retry it; stay inside the project." };
      }
      return { block: true, reason: "Not allowed without approval in non-interactive mode (set CASTAWAY_AUTO_APPROVE=1)." };
    }

    const turn = queue.then(async () => {
      // Interrupted while waiting in line: the calls left are not asked about.
      if (ctx.signal?.aborted) return { allowed: false, reason: INTERRUPTED } as const;
      const need = needsApproval(event.toolName, input, ctx.cwd, grants, [...readableRoots()], [...skillRoots()]);
      if (!need.ask) return { allowed: true } as const;
      return ask(ctx, need, grants, remembered);
    });
    queue = turn.catch(() => undefined);
    const result = await turn;
    return result.allowed ? undefined : { block: true, reason: result.reason };
  });

  pi.registerCommand("permissions", {
    description: "Show what is allowed without asking; 'reset' clears this session, 'forget' clears this project's saved rules",
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "reset" || arg === "forget") {
        grants.reset();
        if (arg === "forget" && remembered) {
          remembered.rules = { ...remembered.rules, edits: false, commands: [] };
          saveRules(remembered.file, remembered.rules);
        }
        applyRemembered();
      }
      const families = [...grants.families].map((f) => `${f} …`);
      const saved = remembered
        ? `Saved for this project (${remembered.file}): edits ${remembered.rules.edits ? "allowed" : "ask"}; commands ${
            remembered.rules.commands.length > 0 ? remembered.rules.commands.map((c) => `${c} …`).join(", ") : "none"
          }`
        : "No saved project rules (not inside a project folder).";
      ctx.ui.notify(
        [
          `Everything in the project: ${grants.all ? "allowed for this session" : "no"}`,
          `Edits: ${grants.edits || grants.all ? "allowed" : "ask each time"}`,
          `Temporary folder: ${grants.temps.length > 0 ? `${grants.temps.map((t) => t.name).join(", ")} allowed for this session` : "ask each time"}`,
          `Commands allowed: ${families.length > 0 ? families.join(", ") : "none"}`,
          saved,
          "Read-only commands and test runs never ask. Downloads, installs, scripts shipped by skills and anything else outside the project always ask.",
        ].join("\n"),
        "info",
      );
    },
  });
}
