/**
 * Placeholder-preservation contract for `apply_gender_neutral` (audit ledger row 34).
 *
 * The tool rewrites each locale value with a whole-word regex, and `{` counts as
 * a word boundary. An unmasked run therefore treats the interpolation token
 * `{usuarios}` as the word "usuarios" and rewrites it under every strategy:
 *
 *   latine {usuaries}   elles {usuaris}   x {usuarixs}   descriptive {usuarios y usuarias}
 *
 * The product's own locale validator then rejects the file, exit 1:
 * `Placeholder was not preserved: {usuarios}`.
 *
 * Contract under test, per strategy, on the audit's own fixture:
 *   1. every placeholder in a source value appears byte-identical in the output;
 *   2. the token-bearing key `binding` is left exactly as written, while the
 *      token-free keys are still rewritten;
 *   3. `dialectos validate --locale <out> --locale-base <src> --dialect es-MX
 *      --format json` reports no `markup-placeholder` issue, and the keys that
 *      passed at audit time (`greeting`, `plain`) still pass.
 *
 * Inputs come from the audit record, not from this file:
 *   - fixtures/gender-neutral/original-synthetic-input.json: byte-identical copy,
 *     sha256 asserted below against manifest.json `original_hash`;
 *   - calls.jsonl: one `apply_gender_neutral` call per strategy on a private copy;
 *   - verification.json `first_results`: the recorded defective outputs, used
 *     here as a control that the validator still detects the defect.
 *
 * The validator's exit code is asserted. Until the same-language fix, once the
 * token was preserved `binding` equalled its source and the validator scored an
 * unchanged entry 0% (packages/cli/src/lib/semantic-similarity.ts, the EN→ES
 * copy-paste rule) and exited 1 for that reason alone. `dialectos validate
 * --locale --locale-base` now reads a Spanish base as a same-language
 * adaptation (packages/cli/src/lib/source-language.ts), so a correct output is
 * a clean pass: exit 0, no issue of any kind.
 *
 * Real filesystem, no mocks: the bytes the tool writes are the bytes the CLI
 * reads. The validator runs from packages/cli/dist/cli.js, the binary the audit
 * invoked, so this file needs `pnpm build` first.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ValidationReport } from "@dialectos/types";
import type { ToolResult } from "../lib/types.js";
import { registerI18nTools } from "../tools/i18n.js";

type Strategy = "latine" | "elles" | "x" | "descriptive";
type Locale = Record<string, string>;
type ApplyResult = { path: string; output: Locale; adapted: boolean; changes: string[] };
type CliValidation = { exitCode: number; reports: Array<{ key: string; report: ValidationReport }> };

const STRATEGIES: Strategy[] = ["latine", "elles", "x", "descriptive"];
const cases = STRATEGIES.map((strategy) => ({ strategy }));

/** The audit's input, byte for byte (manifest.json `original_hash`). */
const FIXTURE = fileURLToPath(
  new URL("./fixtures/gender-neutral/original-synthetic-input.json", import.meta.url)
);
const FIXTURE_SHA256 = "e833d879e943be82020e9ec015600297242941c29e691df03cafada4edaca2f4";

/** The binary the audit's validator operator ran (dialectos-neutral-locale-validator). */
const CLI = fileURLToPath(new URL("../../../cli/dist/cli.js", import.meta.url));

/** verification.json `first_results`: what the audit recorded for each strategy. */
const RECORDED_OUTPUT: Record<Strategy, Locale> = {
  latine: {
    greeting: "bienvenides, todes.",
    binding: "Aviso para {usuaries}.",
    plain: "usuaries y amigues.",
  },
  elles: {
    greeting: "bienvenides, elles.",
    binding: "Aviso para {usuaris}.",
    plain: "usuaris y amiguis.",
  },
  x: {
    greeting: "bienvenidxs, todxs.",
    binding: "Aviso para {usuarixs}.",
    plain: "usuarixs y amigxs.",
  },
  descriptive: {
    greeting: "bienvenidos y bienvenidos y bienvenidas, todas y todos y todos.",
    binding: "Aviso para {usuarios y usuarias}.",
    plain: "usuarios y usuarias y amigos y amigas.",
  },
};

/**
 * Every placeholder form the validator checks (output-judge.ts extractPlaceholders):
 * `{name}`, `%{name}`, `{{name}}` and `:name`. `binding`-style words sit next to
 * or inside each token, so a mask that glues to its neighbour fails here.
 */
const PLACEHOLDER_FORMS: Locale = {
  mustache: "Hola {{nombre}}",
  percent: "%{count} restantes",
  snake: "{user_id}",
  ruby: "Aviso:usuarios",
  glued: "amigos{nombre}amigos",
  upper: "USUARIOS {user_id}",
};

/** Keys of the audit fixture that carry no token, so a correct run rewrites them. */
const TOKEN_FREE_KEYS = ["greeting", "plain"] as const;

/** Any private-use character in an output would be a leaked masking sentinel. */
const PRIVATE_USE = /[\uE000-\uF8FF]/;
const PLACEHOLDER_ISSUE = /Placeholder was not preserved/;
const CLI_TIMEOUT_MS = 20_000;

/** Same extraction as the validator's placeholder check, on both sides of the contract. */
function placeholders(text: string): string[] {
  return [
    ...(text.match(/\{[A-Za-z0-9_]+\}/g) || []),
    ...(text.match(/%\{[A-Za-z0-9_]+\}/g) || []),
    ...(text.match(/\{\{[A-Za-z0-9_.-]+\}\}/g) || []),
    ...(text.match(/:[A-Za-z][A-Za-z0-9_]*/g) || []),
  ];
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readLocale(path: string): Locale {
  return JSON.parse(readFileSync(path, "utf8")) as Locale;
}

function captureApplyGenderNeutral(): (params: unknown) => Promise<ToolResult> {
  const handlers = new Map<string, (params: unknown) => Promise<ToolResult>>();
  const server = {
    registerTool: (name: string, _config: unknown, handler: (params: unknown) => Promise<ToolResult>) => {
      handlers.set(name, handler);
    },
  };
  registerI18nTools(server as never, {
    registry: { get() { throw new Error("provider unused"); } } as never,
  });
  const handler = handlers.get("apply_gender_neutral");
  if (!handler) throw new Error("apply_gender_neutral was not registered");
  return handler;
}

function reportFor(reports: CliValidation["reports"], key: string): ValidationReport {
  const entry = reports.find((r) => r.key === key);
  if (!entry) throw new Error(`validator returned no report for key ${key}`);
  return entry.report;
}

function placeholderIssues(reports: CliValidation["reports"]): string[] {
  return reports.flatMap(({ key, report }) =>
    report.outputJudge.issues
      .filter((issue) => issue.category === "markup-placeholder" || PLACEHOLDER_ISSUE.test(issue.message))
      .map((issue) => `${key}: [${issue.category}] ${issue.message}`)
  );
}

describe("apply_gender_neutral keeps interpolation tokens (audit row 34)", () => {
  const dirs: string[] = [];
  const applyGenderNeutral = captureApplyGenderNeutral();

  const newDir = (): string => {
    // /tmp is on the product's test-mode allow list (security getAllowedDirs),
    // which the tool's own path validation consults before it reads or writes.
    const dir = mkdtempSync(join("/tmp", "dialectos-gender-neutral-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** The audit's call shape: a private directory holding the original and, per call, a copy of it. */
  function auditDir(): { dir: string; original: string } {
    const dir = newDir();
    const original = join(dir, "original-synthetic-input.json");
    copyFileSync(FIXTURE, original);
    return { dir, original };
  }

  /** Apply one strategy to a fresh copy of `source`, in place, as calls.jsonl records. */
  async function apply(strategy: Strategy, dir: string, source: string): Promise<ApplyResult> {
    const path = join(dir, `${strategy}.json`);
    copyFileSync(source, path);
    const result = await applyGenderNeutral({ localePath: path, strategy });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const { adapted, changes } = JSON.parse(result.content[0].text) as { adapted: boolean; changes: string[] };
    return { path, output: readLocale(path), adapted, changes };
  }

  /** Write an ad-hoc locale into the audit directory's shape. */
  function writeLocale(dir: string, name: string, locale: Locale): string {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(locale, null, 2) + "\n");
    return path;
  }

  /** The audit's validator call: the built CLI, locale mode, JSON report. */
  function validateWithCli(localePath: string, basePath: string): CliValidation {
    if (!existsSync(CLI)) throw new Error(`CLI not built at ${CLI}; run \`pnpm build\` first`);
    const run = spawnSync(
      process.execPath,
      [CLI, "validate", "--locale", localePath, "--locale-base", basePath, "--dialect", "es-MX", "--format", "json"],
      { cwd: dirname(localePath), encoding: "utf8", timeout: CLI_TIMEOUT_MS }
    );
    if (run.error) throw run.error;
    if (run.signal) throw new Error(`validator killed by ${run.signal}`);
    if (!run.stdout.trim()) throw new Error(`validator exit ${run.status} with no report: ${run.stderr}`);
    return {
      exitCode: run.status ?? -1,
      reports: JSON.parse(run.stdout) as CliValidation["reports"],
    };
  }

  it("uses the audit's fixture byte for byte", () => {
    expect(sha256(readFileSync(FIXTURE))).toBe(FIXTURE_SHA256);
    expect(readLocale(FIXTURE)).toEqual({
      greeting: "Bienvenidos, todos.",
      binding: "Aviso para {usuarios}.",
      plain: "Usuarios y amigos.",
    });
  });

  it.each(cases)("preserves every source placeholder under $strategy", async ({ strategy }) => {
    const { dir, original } = auditDir();
    const source = readLocale(original);
    const { output, adapted, changes } = await apply(strategy, dir, original);

    for (const [key, value] of Object.entries(source)) {
      for (const token of placeholders(value)) {
        expect(output[key], `${key} must keep ${token} byte-identical`).toContain(token);
      }
    }
    expect(output.binding, `${strategy} rewrote the token in binding`).toBe(source.binding);
    expect(changes.filter((change) => change.startsWith("binding:"))).toEqual([]);
    // Rewriting must stay live: a fix that skips every value would satisfy the
    // token checks above without doing the tool's job.
    expect(adapted, `${strategy} reports no adaptation`).toBe(true);
    for (const key of TOKEN_FREE_KEYS) {
      expect(output[key], `${key} carries no token and must still be rewritten`).not.toBe(source[key]);
    }
    expect(JSON.stringify(output)).not.toMatch(PRIVATE_USE);
  });

  it.each(cases)(
    "CLI locale validation passes the $strategy output: exit 0, no issue",
    async ({ strategy }) => {
      const { dir, original } = auditDir();
      const { path } = await apply(strategy, dir, original);
      const { exitCode, reports } = validateWithCli(path, original);

      expect(placeholderIssues(reports), `validator exit ${exitCode}`).toEqual([]);
      // `binding` is byte-identical to its base: valid under a same-language check.
      for (const key of Object.keys(readLocale(original))) {
        expect(reportFor(reports, key).valid, `${key} must pass`).toBe(true);
        expect(reportFor(reports, key).blockingIssues, `${key} must carry no blocking issue`).toEqual([]);
      }
      expect(exitCode).toBe(0);
    },
    CLI_TIMEOUT_MS
  );

  // The two strategies the audit recorded validator transcripts for
  // (locale-validator-correct-bin.json, recorded-elles-locale-validation.json).
  // Proves the oracle in the test above still detects the defect, so an empty
  // placeholder issue list is a verdict and not a blind spot.
  it.each(["latine", "elles"] as const)(
    "control: still rejects the audit's recorded %s output for the lost token",
    (strategy) => {
      const { dir, original } = auditDir();
      const path = writeLocale(dir, `recorded-${strategy}.json`, RECORDED_OUTPUT[strategy]);

      const { exitCode, reports } = validateWithCli(path, original);

      expect(exitCode).toBe(1);
      expect(placeholderIssues(reports)).toEqual([
        "binding: [markup-placeholder] Placeholder was not preserved: {usuarios}",
      ]);
    },
    CLI_TIMEOUT_MS
  );

  it.each(cases)("preserves every placeholder form under $strategy", async ({ strategy }) => {
    const { dir } = auditDir();
    const source = writeLocale(dir, "forms-source.json", PLACEHOLDER_FORMS);
    const { output } = await apply(strategy, dir, source);

    for (const [key, value] of Object.entries(PLACEHOLDER_FORMS)) {
      for (const token of placeholders(value)) {
        expect(output[key], `${key} must keep ${token} byte-identical`).toContain(token);
      }
    }
    // `:name` has no closing delimiter: text appended after it would still
    // "contain" the token, so the whole value must survive untouched.
    expect(output.ruby).toBe(PLACEHOLDER_FORMS.ruby);
    // Masking a token must not silence the words around it.
    expect(output.glued).not.toBe(PLACEHOLDER_FORMS.glued);
    expect(output.upper).not.toBe(PLACEHOLDER_FORMS.upper);
    expect(JSON.stringify(output)).not.toMatch(PRIVATE_USE);
  });
});
