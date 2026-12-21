import { describe, expect, it } from "vitest";
import { jsonErrorOffset, lineColumn } from "../json-error-position.js";

/** The position V8 names for a text it rejects; undefined when its message carries none. */
function v8Offset(text: string): number | undefined {
  try {
    JSON.parse(text);
    return undefined;
  } catch (error) {
    const match = /at position (\d+)/.exec((error as Error).message);
    return match ? Number(match[1]) : undefined;
  }
}

describe("jsonErrorOffset", () => {
  it("returns -1 for text JSON.parse accepts", () => {
    const accepted = [
      "{}",
      "[]",
      '{"a":1,"b":[true,false,null,"x\\u00e9"]}',
      ' {"s":"a\\"b\\/c\\n\\t"} ',
      "-1.5e+10",
      '"top level"',
      "[1,\n2]",
    ];
    for (const text of accepted) {
      expect(() => JSON.parse(text)).not.toThrow();
      expect(jsonErrorOffset(text)).toBe(-1);
    }
  });

  it.each([
    ["{broken", 1],
    ['{\n  "apiKey": PROBEBMARKER123,\n  "x":1}', 14],
    ['{"model": "a" "apiUrl": "b"}', 14],
    ['{"a":}', 5],
    ["[1,2", 4],
    ['{"a": 01}', 7],
    ['"unterminated', 13],
    ['{"a": "\\q"}', 8],
    ['{"a": "\\u12g4"}', 11],
    ['{"a": "tab\there"}', 10],
    ["[1,]", 3],
    ["truex", 4],
    ["{} extra", 3],
    ["", 0],
  ])("finds the first failure in %j at %i", (text, offset) => {
    expect(() => JSON.parse(text)).toThrow();
    expect(jsonErrorOffset(text)).toBe(offset);
    // Wherever V8 names a position, it is the same one.
    expect(v8Offset(text)).toBe(v8Offset(text) === undefined ? undefined : offset);
  });

  it("lineColumn counts lines and columns from 1", () => {
    expect(lineColumn('{"a":}', 5)).toEqual({ line: 1, column: 6 });
    expect(lineColumn('{\n  "apiKey": X', 14)).toEqual({ line: 2, column: 13 });
  });
});
