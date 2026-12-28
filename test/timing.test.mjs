import { test } from "node:test";
import assert from "node:assert/strict";
import timing from "../extensions/timing/index.ts";
import { covered, describeTimes, duration, RequestClock } from "../extensions/timing/clock.ts";

test("model, tools and the wait for an answer are counted apart", () => {
  const c = new RequestClock();
  assert.equal(c.read(5), undefined);
  c.begin(1000);
  c.modelStarted(1100);
  c.modelEnded(11_100);
  c.waitStarted(11_100);
  c.waitEnded(31_100);
  c.toolEnded(33_100, 2000);
  c.toolEnded(33_100, 1500); // side by side with the first
  c.toolEnded(33_200, undefined); // refused: it never ran
  c.modelStarted(33_200);
  c.modelEnded(34_200);
  assert.deepEqual(c.read(37_000), { total: 36_000, model: 11_000, tools: 2000, waiting: 20_000, other: 3000 });
  c.begin(50_000);
  assert.equal(c.read(50_001), undefined, "a new request starts from zero");
});

test("overlapping times count once", () => {
  assert.equal(covered([[0, 10], [5, 8], [9, 12], [20, 21]]), 13);
});

test("the summary is one readable line", () => {
  assert.equal(describeTimes({ total: 887_000, model: 552_400, tools: 640, waiting: 330_000, other: 400 }), "Time 14m 47s: model 9m 12s · tools 0.6s · waiting for you 5m 30s");
  assert.match(describeTimes({ total: 9000, model: 1000, tools: 0, waiting: 0, other: 8000 }), /other 8\.0s$/);
  assert.deepEqual([duration(9960), duration(59_600), duration(3_720_000)], ["10s", "1m 0s", "1h 2m"]);
});

test("the end of a request leaves an entry in the session; follow-up work adds to the same request", () => {
  /** @type {Record<string, any>} */
  const on = {};
  /** @type {any[]} */
  const entries = [];
  timing(/** @type {any} */ ({ on: (/** @type {string} */ name, /** @type {unknown} */ fn) => (on[name] = fn), registerEntryRenderer() {}, appendEntry: (/** @type {string} */ type, /** @type {unknown} */ data) => entries.push([type, data]) }));
  const turn = () => {
    on.turn_start({});
    on.message_end({ message: { role: "assistant" } });
  };
  on.agent_settled({});
  assert.equal(entries.length, 0);
  on.before_agent_start({ messageType: "user" });
  turn();
  on.agent_settled({});
  on.before_agent_start({ messageType: "custom" });
  turn();
  on.agent_settled({});
  assert.equal(entries.length, 2);
  assert.equal(entries[0][0], "castaway-time");
  assert.ok(entries[1][1].total >= entries[0][1].total);
});
