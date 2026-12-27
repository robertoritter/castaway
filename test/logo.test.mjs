import { test } from "node:test";
import assert from "node:assert/strict";
import { ansiColors, packGlyph, renderLogo, siteLine } from "../extensions/core/logo.ts";

test("packs two pixel rows into one half-block line", () => {
  assert.deepEqual(packGlyph(["#.#.", "##.."]), ["█▄▀ "]);
});

test("renders the wordmark as 4 lines with sea and sand segments", () => {
  const lines = renderLogo({ sea: "<P>", sand: "<G>", reset: "</>" });
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.ok(line.startsWith("<P>"));
    assert.equal((line.match(/<G>/g) ?? []).length, 1);
  }
  const plain = lines.map((l) => l.replace(/<\/?[PG]?>/g, ""));
  const widths = new Set(plain.map((l) => [...l].length));
  assert.equal(widths.size, 1, "all lines have the same width");
});

test("uses true color only when the terminal supports it", () => {
  assert.match(ansiColors({ COLORTERM: "truecolor" }).sea, /38;2;14;165;233/);
  assert.match(ansiColors({}).sea, /38;5;38/);
});

test("the author's site sits at the right edge and never overflows", () => {
  const plain = (/** @type {number} */ width) => siteLine(width, {}).replace(/\x1b\[[0-9;]*m/g, "");
  assert.equal(plain(40).length, 40);
  assert.match(plain(40), /^ +cube4code\.com $/);
  for (let width = 0; width < 40; width++) assert.ok(plain(width).length <= width, `width ${width}`);
});

test("the site is white, with a purple 4 and a gray .com", () => {
  assert.ok(siteLine(40, {}).endsWith("\x1b[38;5;231mcube\x1b[38;5;141m4\x1b[38;5;231mcode\x1b[38;5;247m.com\x1b[39m "));
  assert.match(siteLine(40, { COLORTERM: "truecolor" }), /38;2;168;137;255m4/);
});
