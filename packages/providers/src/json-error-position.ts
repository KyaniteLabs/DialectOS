/**
 * Where a text stops being JSON (RFC 8259), as an offset we compute ourselves.
 *
 * V8's `JSON.parse` message quotes the text around the error, and the config
 * file's text holds the API key. `dialectos` reports a line and column of its
 * own instead, so the message never carries a byte of the file.
 */

/** Offset of the first character where `text` fails the JSON grammar; -1 when it parses. */
export function jsonErrorOffset(text: string): number {
  let i = 0;
  const n = text.length;

  function skipWhitespace(): void {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
  }

  /** The offset where a string literal fails, or undefined when it reads to its closing quote. */
  function string(): number | undefined {
    if (text[i] !== '"') return i;
    i++;
    while (i < n) {
      const c = text[i];
      if (c === '"') {
        i++;
        return undefined;
      }
      if (c.charCodeAt(0) < 0x20) return i;
      if (c === "\\") {
        // The offending character after the backslash, as V8 reports it.
        if (!'"\\/bfnrtu'.includes(text[i + 1] ?? "")) return i + 1;
        if (text[i + 1] === "u") {
          // The offset of the first digit that is not hex, as V8 reports it.
          for (let k = 0; k < 4; k++) {
            if (!/[0-9a-fA-F]/.test(text[i + 2 + k] ?? "")) return i + 2 + k;
          }
          i += 6;
          continue;
        }
        i += 2;
        continue;
      }
      i++;
    }
    return i;
  }

  /** The offset where a value fails, or undefined when it reads whole. */
  function value(): number | undefined {
    skipWhitespace();
    if (i >= n) return i;
    const c = text[i];
    if (c === '"') return string();
    if (c === "{" || c === "[") {
      const closing = c === "{" ? "}" : "]";
      i++;
      skipWhitespace();
      if (text[i] === closing) {
        i++;
        return undefined;
      }
      for (;;) {
        if (c === "{") {
          skipWhitespace();
          const key = string();
          if (key !== undefined) return key;
          skipWhitespace();
          if (text[i] !== ":") return i;
          i++;
        }
        const inner = value();
        if (inner !== undefined) return inner;
        skipWhitespace();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === closing) {
          i++;
          return undefined;
        }
        return i;
      }
    }
    for (const literal of ["true", "false", "null"]) {
      if (text.startsWith(literal, i)) {
        i += literal.length;
        return undefined;
      }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!number) return i;
    i += number[0].length;
    return undefined;
  }

  const failed = value();
  if (failed !== undefined) return failed;
  skipWhitespace();
  return i < n ? i : -1;
}

/** 1-based line and column of `offset` in `text` (the first character is line 1, column 1). */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split("\n").length, column: offset - before.lastIndexOf("\n") };
}
