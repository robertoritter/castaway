// Reasoning and the answer share one limit of tokens per response. Without a cap of its own,
// a long plan uses all of it and the file being written comes out cut. llama.cpp takes a cap
// per request; when it is reached, the server closes the reasoning and the model answers.
// Pure: no Pi imports.
//
// Default: 16,384 tokens, or half of a response too short for that. castaway.json may set it:  "reasoningLimit": 6000
// (tokens; 0 turns it off). Other servers have no such field, so nothing is sent to them.

import type { ServerType } from "./config.ts";

/** Said at the end of a reasoning that was stopped, so the model goes on from its plan. */
export const STOPPED =
  "\n\nI reached the reasoning limit, so I stop planning here and act on what I have. If there is a long file to write, I write it in parts.\n";

/** Enough for a long plan: one that wrote a good page used 14,700 tokens. */
const DEFAULT_LIMIT = 16_384;

/** The part of a response the answer always keeps, whatever limit was set. */
const ANSWER_SHARE = 0.25;

export function parseReasoningLimit(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;
}

/** The cap for a response of `maxTokens`, or undefined for none. */
export function reasoningLimit(maxTokens: number, setting?: number): number | undefined {
  if (setting === 0) return undefined;
  const limit = Math.min(setting ?? Math.min(DEFAULT_LIMIT, Math.floor(maxTokens / 2)), Math.floor(maxTokens * (1 - ANSWER_SHARE)));
  return limit > 0 ? limit : undefined;
}

/** Adds the cap to a request, never replacing one it already carries. */
export function withReasoningLimit(payload: unknown, serverType: ServerType, setting?: number): unknown {
  if (serverType !== "llamacpp" || typeof payload !== "object" || payload === null || Array.isArray(payload)) return payload;
  const p = payload as Record<string, unknown>;
  if (p.thinking_budget_tokens !== undefined || typeof p.max_tokens !== "number") return payload;
  const limit = reasoningLimit(p.max_tokens, setting);
  return limit === undefined ? payload : { ...p, thinking_budget_tokens: limit, reasoning_budget_message: STOPPED };
}

export function describeReasoningLimit(serverType: ServerType, maxTokens: number, setting?: number): string {
  if (serverType !== "llamacpp") return "not supported by this server";
  const limit = reasoningLimit(maxTokens, setting);
  return limit === undefined ? "none" : `${limit.toLocaleString("en-US")} of the ${maxTokens.toLocaleString("en-US")} tokens of a response`;
}
