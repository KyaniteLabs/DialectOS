import { afterEach, describe, expect, it, vi } from "vitest";
import { writeError } from "../lib/output.js";

describe("writeError hints", () => {
  afterEach(() => vi.restoreAllMocks());

  function stderrOf(message: string): string {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    writeError(message);
    return write.mock.calls.map((call) => String(call[0])).join("");
  }

  it("adds no dialect hint to a config-file error, which names its own way out", () => {
    const text = stderrOf(
      "Invalid dialectos config at /home/u/.config/dialectos/config.json: not valid JSON at line 4, column 13. Run `dialectos configure` to write it again."
    );
    expect(text).toContain("dialectos configure");
    expect(text).not.toContain("dialects list");
  });

  it("still adds the dialect hint to an invalid dialect", () => {
    const text = stderrOf("Invalid dialect: es-XX. Valid dialects are: es-MX, es-ES");
    expect(text).toContain("dialects list");
  });
});
