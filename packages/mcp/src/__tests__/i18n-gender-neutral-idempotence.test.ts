/**
 * Fixed-point contract for `apply_gender_neutral` (audit ledger row 35).
 *
 * The tool advertises `idempotentHint: true`, which promises an MCP client
 * that a repeated or retried call has no additional effect. At audit time the
 * descriptive strategy ran its substitutions one after another, so each later
 * substitution rewrote the output of an earlier one: "Bienvenidos, todos."
 * became "… bienvenidos y bienvenidos y bienvenidas, todas y todos y todos",
 * and a second call on that saved output expanded it again.
 *
 * Contract under test, per strategy, on the real filesystem (no mocks: the
 * unit suite mocks writeLocaleFile and cannot see bytes, inodes or modes):
 *   1. the tool keeps `idempotentHint: true`, so the fixed point must hold;
 *   2. applied to its own saved output, it reports `adapted: false` with no
 *      changes and leaves every byte of the file as it saved it;
 *   3. descriptive pairs the audit's own sentence once, without chaining;
 *   4. a run that changes nothing leaves the file itself untouched (same
 *      inode, mode and mtime), so a retry does not replace a file it did not
 *      change.
 *
 * Inputs: the audit's input fixture (pinned byte for byte by the row 34 suite)
 * and one locale carrying every replacement source in the shapes the audit
 * exercised (bare, capitalised, all caps, and beside interpolation tokens).
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolResult } from "../lib/types.js";
import { registerI18nTools } from "../tools/i18n.js";

type Strategy = "latine" | "elles" | "x" | "descriptive";
type Locale = Record<string, string>;
type ApplyResult = { adapted: boolean; changes: string[] };
type Registration = { annotations?: Record<string, unknown> };

const STRATEGIES: Strategy[] = ["latine", "elles", "x", "descriptive"];
const cases = STRATEGIES.map((strategy) => ({ strategy }));

/** The audit's input, byte for byte (sha256 pinned by the row 34 suite). */
const AUDIT_INPUT = fileURLToPath(
  new URL("./fixtures/gender-neutral/original-synthetic-input.json", import.meta.url)
);

/** Every replacement source, bare, capitalised, in caps and beside tokens. */
const EVERY_SOURCE: Locale = {
  pairs: "Todos y todas: bienvenidos, bienvenidas, usuarios, amigos, niños, alumnos, profesores, trabajadores, empleados",
  cased: "BIENVENIDOS. Todos. Bienvenidas.",
  token: "Aviso para {usuarios}: hay {{count}} :n %{x}",
};

function captureApplyGenderNeutral(): {
  annotations: Record<string, unknown> | undefined;
  handler: (params: unknown) => Promise<ToolResult>;
} {
  const handlers = new Map<string, (params: unknown) => Promise<ToolResult>>();
  const registrations = new Map<string, Registration>();
  const server = {
    registerTool: (
      name: string,
      config: Registration,
      handler: (params: unknown) => Promise<ToolResult>
    ) => {
      handlers.set(name, handler);
      registrations.set(name, config);
    },
  };
  registerI18nTools(server as never, {
    registry: { get() { throw new Error("provider unused"); } } as never,
  });
  const handler = handlers.get("apply_gender_neutral");
  if (!handler) throw new Error("apply_gender_neutral was not registered");
  return { annotations: registrations.get("apply_gender_neutral")?.annotations, handler };
}

/** The same file identity a retry must preserve: inode, mode and mtime. */
function fileIdentity(path: string): { ino: number; mode: number; mtimeMs: number } {
  const stats = statSync(path);
  return { ino: stats.ino, mode: stats.mode, mtimeMs: stats.mtimeMs };
}

describe("apply_gender_neutral honors idempotentHint (audit row 35)", () => {
  const dirs: string[] = [];
  const tool = captureApplyGenderNeutral();

  const newDir = (): string => {
    // /tmp is on the product's test-mode allow list (security getAllowedDirs),
    // which the tool's own path validation consults before it reads or writes.
    const dir = mkdtempSync(join("/tmp", "dialectos-gender-neutral-idempotence-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Apply one strategy in place, exactly as an MCP client calls the tool. */
  async function apply(path: string, strategy: Strategy): Promise<ApplyResult> {
    const result = await tool.handler({ localePath: path, strategy });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return JSON.parse(result.content[0].text) as ApplyResult;
  }

  it("advertises idempotentHint, so the fixed point below must hold", () => {
    expect(tool.annotations?.idempotentHint).toBe(true);
  });

  it.each(cases)("$strategy is a fixed point on its own saved output", async ({ strategy }) => {
    const dir = newDir();
    const path = join(dir, "es.json");
    copyFileSync(AUDIT_INPUT, path);
    const original = readFileSync(path, "utf8");

    const first = await apply(path, strategy);
    // Rewriting must stay live: a tool that skips every value would satisfy
    // the checks below without doing its job.
    expect(first.adapted, `${strategy} must rewrite the audit's input`).toBe(true);
    expect(readFileSync(path, "utf8")).not.toBe(original);
    const saved = readFileSync(path);
    const savedIdentity = fileIdentity(path);

    const second = await apply(path, strategy);
    expect(second.adapted, `${strategy} second run reports an adaptation`).toBe(false);
    expect(second.changes).toEqual([]);
    expect(readFileSync(path).equals(saved), `${strategy} second run changed the file`).toBe(true);
    expect(fileIdentity(path)).toEqual(savedIdentity);

    const third = await apply(path, strategy);
    expect(third.adapted).toBe(false);
    expect(readFileSync(path).equals(saved)).toBe(true);
  });

  it.each(cases)("$strategy is a fixed point on every replacement source", async ({ strategy }) => {
    const dir = newDir();
    const path = join(dir, "es.json");
    writeFileSync(path, JSON.stringify(EVERY_SOURCE, null, 2) + "\n");

    const first = await apply(path, strategy);
    expect(first.adapted, `${strategy} must rewrite the sources`).toBe(true);
    const saved = readFileSync(path);

    const second = await apply(path, strategy);
    expect(second.adapted, `${strategy} second run reports an adaptation`).toBe(false);
    expect(second.changes).toEqual([]);
    expect(readFileSync(path).equals(saved), `${strategy} second run changed the file`).toBe(true);
  });

  it("descriptive pairs the audit's sentence once, without chaining", async () => {
    const dir = newDir();
    const path = join(dir, "es.json");
    copyFileSync(AUDIT_INPUT, path);

    const first = await apply(path, "descriptive");

    expect(first.adapted).toBe(true);
    expect(first.changes).toEqual([
      "greeting: Bienvenidos -> bienvenidos y bienvenidas",
      "greeting: todos -> todas y todos",
      "plain: Usuarios -> usuarios y usuarias",
      "plain: amigos -> amigos y amigas",
    ]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      greeting: "Bienvenidos y bienvenidas, todas y todos.",
      binding: "Aviso para {usuarios}.",
      plain: "Usuarios y usuarias y amigos y amigas.",
    });
  });

  it("a run that changes nothing leaves the file untouched", async () => {
    const dir = newDir();
    const path = join(dir, "es.json");
    writeFileSync(path, JSON.stringify({ plain: "Hola mundo", other: "Buenos días" }, null, 2) + "\n", {
      mode: 0o600,
    });
    const before = readFileSync(path);
    const beforeIdentity = fileIdentity(path);

    const result = await apply(path, "descriptive");

    expect(result.adapted).toBe(false);
    expect(result.changes).toEqual([]);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(fileIdentity(path)).toEqual(beforeIdentity);
  });
});
