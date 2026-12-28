import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReasoningLimit, reasoningLimit, withReasoningLimit } from "../extensions/server/reasoning-limit.ts";
import { loadServers, saveServers } from "../extensions/server/servers.ts";

test("no limit unless one is set, and a set limit always leaves room for the answer", () => {
  assert.equal(reasoningLimit(16_384), undefined);
  assert.equal(reasoningLimit(16_384, 0), undefined);
  assert.equal(reasoningLimit(16_384, 6000), 6000);
  assert.equal(reasoningLimit(16_384, 50_000), 12_288);
  assert.equal(reasoningLimit(1000, 6000), 750, "a nearly full context shortens the response, and the limit with it");
  for (const bad of ["6000", -1, Number.NaN, null, undefined]) assert.equal(parseReasoningLimit(bad), undefined);
});

test("the request goes out untouched without a setting; with one, only llama.cpp gets it", () => {
  const request = { model: "m", max_tokens: 16_384 };
  assert.equal(withReasoningLimit(request, "llamacpp"), request);
  assert.equal(withReasoningLimit(request, "llamacpp", 0), request);
  const sent = /** @type {any} */ (withReasoningLimit(request, "llamacpp", 6000));
  assert.equal(sent.thinking_budget_tokens, 6000);
  assert.match(sent.reasoning_budget_message, /limit/);
  assert.equal(sent.max_tokens, 16_384);
  for (const type of /** @type {const} */ (["ollama", "lmstudio", "openai-compatible"])) assert.equal(withReasoningLimit(request, type, 6000), request);
  const own = { ...request, thinking_budget_tokens: 5 };
  assert.equal(withReasoningLimit(own, "llamacpp", 6000), own);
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
