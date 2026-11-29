/**
 * Real-filesystem contract for apply_gender_neutral interpolation tokens.
 * The handler must transform surrounding Spanish words without rewriting tokens.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerI18nTools } from "../tools/i18n.js";

function captureHandler(): (params: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }> {
  const handlers = new Map<string, (params: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const server = {
    registerTool: (
      name: string,
      _config: unknown,
      handler: (params: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>,
    ) => {
      handlers.set(name, handler);
    },
  };
  registerI18nTools(server as never, {
    registry: { get() { throw new Error("provider unused"); } } as never,
    rateLimiter: { acquire: async () => {} } as never,
  });
  const handler = handlers.get("apply_gender_neutral");
  if (!handler) throw new Error("apply_gender_neutral was not registered");
  return handler;
}

describe("apply_gender_neutral interpolation tokens", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["latine", "amigues{nombre}amigues"],
    ["elles", "amiguis{nombre}amiguis"],
    ["x", "amigxs{nombre}amigxs"],
    ["descriptive", "amigos y amigas{nombre}amigos y amigas"],
  ] as const)(
    "preserves interpolation tokens byte-identically under %s while transforming surrounding words",
    async (strategy, expectedAdjacent) => {
      const dir = mkdtempSync(join("/tmp", "dialectos-placeholders-"));
      dirs.push(dir);
      const localePath = join(dir, "es.json");
      const original = {
        binding: "Aviso para {usuarios}.",
        adjacent: "amigos{nombre}amigos",
        otherTokens: "Hola {{nombre}}, %{count}, {user_id}, :usuarios; bienvenidos.",
      };
      writeFileSync(localePath, `${JSON.stringify(original, null, 2)}\n`);

      const handler = captureHandler();
      const result = await handler({ localePath, strategy });

      expect(result.isError).not.toBe(true);
      const output = JSON.parse(readFileSync(localePath, "utf8")) as typeof original;
      expect(output.binding).toBe("Aviso para {usuarios}.");
      expect(output.adjacent).toBe(expectedAdjacent);
      expect(output.otherTokens).toContain("{{nombre}}");
      expect(output.otherTokens).toContain("%{count}");
      expect(output.otherTokens).toContain("{user_id}");
      expect(output.otherTokens).toContain(":usuarios");
      expect(output.otherTokens).not.toBe(original.otherTokens);
      const { changes } = JSON.parse(result.content[0].text) as { changes: string[] };
      expect(changes.some((change) => change.startsWith("binding:"))).toBe(false);
    },
  );
});
