import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import cutOff from "../extensions/cut-off/index.ts";

/** @type {(event: any) => any} */
let onEnd = () => undefined;
cutOff(/** @type {any} */ ({ on: (/** @type {string} */ _name, /** @type {typeof onEnd} */ fn) => (onEnd = fn) }));

const CUT = (/** @type {string} */ tool) =>
  `Tool call "${tool}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`;
const result = (/** @type {string} */ toolName, /** @type {string} */ text, isError = true) => ({ message: { role: "toolResult", toolCallId: "c1", toolName, isError, content: [{ type: "text", text }] } });

test("a cut write is answered with how to write in parts, not with 'send it all again'", () => {
  const { message } = onEnd(result("write", CUT("write")));
  const text = message.content[0].text;
  assert.match(text, /Nothing was written/);
  assert.match(text, /one write call .* then one edit call per part/);
  assert.doesNotMatch(text, /complete arguments/);
  assert.deepEqual([message.toolCallId, message.isError], ["c1", true], "still an error, for the same call");
  assert.match(onEnd(result("edit", CUT("edit"))).message.content[0].text, /one edit call at a time/);
  assert.match(onEnd(result("bash", CUT("bash"))).message.content[0].text, /Nothing was run/);
});

test("other results are left alone", () => {
  assert.equal(onEnd(result("write", "Permission denied")), undefined);
  assert.equal(onEnd(result("bash", CUT("write"), false)), undefined, "a command that printed the sentence");
  assert.equal(onEnd(result("some_tool", CUT("some_tool"))), undefined);
  assert.equal(onEnd({ message: { role: "assistant", content: [] } }), undefined);
});

test("Pi still words it this way", () => {
  const loop = new URL("./agent-loop.js", import.meta.resolve("@earendil-works/pi-agent-core"));
  assert.match(readFileSync(loop, "utf8"), /was not executed: the response hit the output token limit/);
});
