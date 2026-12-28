import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReasoningLimit, reasoningLimit, withReasoningLimit } from "../extensions/server/reasoning-limit.ts";
import { maxOutputTokens } from "../extensions/server/provider.ts";
import { loadServers, saveServers } from "../extensions/server/servers.ts";

test("reasoning gets 16,384 tokens by default, or half of a shorter response, and the answer always keeps room", () => {
  assert.equal(reasoningLimit(maxOutputTokens(65_536)), 16_384);
  assert.equal(reasoningLimit(maxOutputTokens(262_144)), 16_384);
  assert.equal(reasoningLimit(maxOutputTokens(32_768)), 4096);
  assert.equal(reasoningLimit(32_768, 20_000), 20_000);
  assert.equal(reasoningLimit(16_384), 8192);
  assert.equal(reasoningLimit(16_384, 6000), 6000);
  assert.equal(reasoningLimit(16_384, 50_000), 12_288);
  assert.equal(reasoningLimit(1000, 6000), 750, "a nearly full context shortens the response, and the limit with it");
  assert.equal(reasoningLimit(16_384, 0), undefined);
  for (const bad of ["6000", -1, Number.NaN, null, undefined]) assert.equal(parseReasoningLimit(bad), undefined);
});

test("only llama.cpp gets the limit, and one already in the request stays", () => {
  const request = { model: "m", max_tokens: 16_384 };
  const sent = /** @type {any} */ (withReasoningLimit(request, "llamacpp"));
  assert.equal(sent.thinking_budget_tokens, 8192);
  assert.match(sent.reasoning_budget_message, /limit/);
  assert.equal(sent.max_tokens, 16_384);
  for (const type of /** @type {const} */ (["ollama", "lmstudio", "openai-compatible"])) assert.equal(withReasoningLimit(request, type), request);
  assert.equal(withReasoningLimit(request, "llamacpp", 0), request);
  const own = { ...request, thinking_budget_tokens: 5 };
  assert.equal(withReasoningLimit(own, "llamacpp"), own);
});

test("the setting is read from castaway.json and survives a save", () => {
  const dir = mkdtempSync(join(tmpdir(), "castaway-limit-"));
  try {
    const server = { server: { type: "llamacpp", baseUrl: "http://127.0.0.1:1/v1", key: { from: "none" } } };
    writeFileSync(join(dir, "castaway.json"), JSON.stringify({ servers: { main: server }, active: "main", modeModels: {}, reasoningLimit: 6000 }));
    const loaded = loadServers(dir);
    assert.equal(loaded?.reasoningLimit, 6000);
    if (loaded) saveServers(dir, loaded);
    assert.equal(JSON.parse(readFileSync(join(dir, "castaway.json"), "utf8")).reasoningLimit, 6000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
