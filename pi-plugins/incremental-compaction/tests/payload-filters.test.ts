import { expect, test } from "bun:test";
import { terminal, json } from "../src/payload-filters.ts";

test("terminal removes only styling and preserves literal text and other controls", () => {
  expect(terminal("\x1b[31mERROR\x1b[0m café\n  code")).toBe("ERROR café\n  code");
  expect(terminal("\\u001b[31m\x1b[2J\r\x1b]8;;url\x07link")).toBe("\\u001b[31m\x1b[2J\r\x1b]8;;url\x07link");
});
test("JSON removes only external whitespace, preserving exact literals and invalid input", () => {
  const literal = JSON.stringify('a  b\n"c\\');
  const input = ` { "n": 9007199254740993123, "n": -0, "e": 1e+09, "s": ${literal}, "a": [true, null] } `;
  expect(json(input)).toBe(`{"n":9007199254740993123,"n":-0,"e":1e+09,"s":${literal},"a":[true,null]}`);
  for (const text of ['code  here\n', '{"x":}', '{ /* comment */ "x": 1}', '[1,]', '1 2', '']) expect(json(text)).toBe(text);
  expect(json(json(input))).toBe(json(input));
});
