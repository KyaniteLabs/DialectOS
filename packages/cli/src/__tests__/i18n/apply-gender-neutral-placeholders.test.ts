/**
 * Placeholder-preservation contract for the CLI twin of `apply_gender_neutral`:
 * `dialectos i18n apply-gender-neutral` (audit ledger row 34, residual).
 *
 * PR #290 masked interpolation tokens in the MCP handler only. The CLI command
 * kept running its whole-word regexes over the raw locale value, and `{` counts
 * as a word boundary, so `{usuarios}` was rewritten as the word "usuarios":
 *
 *   latine {usuaries}   elles {usuaries}   x, descriptive: left alone
 *
 * The product's own locale validator then rejected the file, exit 1:
 * `Placeholder was not preserved: {usuarios}`.
 *
 * Contract under test, per strategy, on the audit's own fixture, through the
 * built binary (packages/cli/dist/cli.js; run `pnpm build` first):
 *   1. every placeholder in a source value appears byte-identical in the output;
 *   2. the token-bearing key `binding` is left exactly as written and is not
 *      reported as a change, while the token-free keys are still rewritten;
 *   3. `dialectos validate --locale <out> --locale-base <src> --dialect es-MX
 *      --format json` exits 0 with no `markup-placeholder` issue.
 *
 * Inputs come from the audit record, not from this file:
 *   - fixtures/gender-neutral/original-synthetic-input.json (MCP package):
 *     byte-identical copy, sha256 asserted below against manifest.json
 *     `original_hash`;
 *   - verification.json `first_results`: the recorded defective outputs, used
 *     here as a control that the validator still detects the defect.
 *
 * Real filesystem, no mocks: the bytes the CLI writes are the bytes the CLI
 * reads back.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ValidationReport } from "@dialectos/types";

type Strategy = "latine" | "elles" | "x" | "descriptive";
type Locale = Record<string, string>;
type CliValidation = { exitCode: number; reports: Array<{ key: string; report: ValidationReport }> };

const STRATEGIES: Strategy[] = ["latine", "elles", "x", "descriptive"];
const cases = STRATEGIES.map((strategy) => ({ strategy }));

/** The audit's input, byte for byte (manifest.json `original_hash`). */
const FIXTURE = fileURLToPath(
  new URL("../../../../mcp/src/__tests__/fixtures/gender-neutral/original-synthetic-input.json", import.meta.url)
);
const FIXTURE_SHA256 = "e833d879e943be82020e9ec015600297242941c29e691df03cafada4edaca2f4";

/** The binary a person runs: `dialectos` is packages/cli/dist/cli.js. */
const CLI = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));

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
 * `{name}`, `%{name}`, `{{name}}` and `:name`. Gendered words sit next to or
 * inside each token, so a mask that glues to its neighbour fails here.
 */
const PLACEHOLDER_FORMS: Locale = {
  mustache: "Hola {{nombre}}",
  percent: "%{count} restantes",
  snake: "{user_id}",
  ruby: "Aviso:usuarios",
  glued: "amigos{nombre}amigos",
  upper: "TODOS {user_id}",
};

/** Keys of the audit fixture that carry no token, so a correct run rewrites them. */
const TOKEN_FREE_KEYS = ["greeting", "plain"] as const;

/** Any private-use character in an output would be a leaked masking sentinel. */
const PRIVATE_USE = /[\uE000-\uF8FF]/;
const PLACEHOLDER_ISSUE = /Placeholder was not preserved/;
const CLI_TIMEOUT_MS = 60_000;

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

function writeLocale(path: string, locale: Locale): void {
  writeFileSync(path, JSON.stringify(locale, null, 2) + "\n");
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

describe("i18n apply-gender-neutral keeps interpolation tokens (audit row 34, CLI twin)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** A private directory holding the original: the audit's working shape. */
  function auditDir(): { dir: string; original: string } {
    // /tmp is on the product's test-mode allow list (security getAllowedDirs),
    // which the CLI consults before it reads or writes a locale file.
    const dir = mkdtempSync(join("/tmp", "dialectos-cli-gender-neutral-"));
    dirs.push(dir);
    const original = join(dir, "original-synthetic-input.json");
    copyFileSync(FIXTURE, original);
    return { dir, original };
  }

  /** Run the built CLI in the directory that holds the locale files. */
  function cli(args: string[], cwd: string): { exitCode: number; stdout: string; stderr: string } {
    if (!existsSync(CLI)) throw new Error(`CLI not built at ${CLI}; run \`pnpm build\` first`);
    const run = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
    });
    if (run.error) throw run.error;
    if (run.signal) throw new Error(`CLI killed by ${run.signal}`);
    return { exitCode: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
  }

  /** `dialectos i18n apply-gender-neutral <copy> --strategy <s>`, in place. */
  function apply(strategy: Strategy, dir: string, source: string): { path: string; output: Locale; stdout: string } {
    const path = join(dir, `${strategy}.json`);
    copyFileSync(source, path);
    const run = cli(["i18n", "apply-gender-neutral", path, "--strategy", strategy], dir);
    expect(run.exitCode, run.stderr).toBe(0);
    return { path, output: readLocale(path), stdout: run.stdout };
  }

  /** The audit's validator call: locale mode, JSON report. */
  function validateWithCli(localePath: string, basePath: string, dir: string): CliValidation {
    const run = cli(
      ["validate", "--locale", localePath, "--locale-base", basePath, "--dialect", "es-MX", "--format", "json"],
      dir
    );
    if (!run.stdout.trim()) throw new Error(`validator exit ${run.exitCode} with no report: ${run.stderr}`);
    return { exitCode: run.exitCode, reports: JSON.parse(run.stdout) as CliValidation["reports"] };
  }

  it("uses the audit's fixture byte for byte", () => {
    expect(sha256(readFileSync(FIXTURE))).toBe(FIXTURE_SHA256);
    expect(readLocale(FIXTURE)).toEqual({
      greeting: "Bienvenidos, todos.",
      binding: "Aviso para {usuarios}.",
      plain: "Usuarios y amigos.",
    });
  });

  it.each(cases)("preserves every source placeholder under $strategy", ({ strategy }) => {
    const { dir, original } = auditDir();
    const source = readLocale(original);
    const { output, stdout } = apply(strategy, dir, original);

    for (const [key, value] of Object.entries(source)) {
      for (const token of placeholders(value)) {
        expect(output[key], `${key} must keep ${token} byte-identical`).toContain(token);
      }
    }
    expect(output.binding, `${strategy} rewrote the token in binding`).toBe(source.binding);
    expect(stdout.split("\n").filter((line) => line.trim().startsWith("- binding:"))).toEqual([]);
    // Rewriting must stay live: a fix that skips every value would satisfy the
    // token checks above without doing the command's job.
    expect(stdout).toMatch(/with \d+ changes:/);
    for (const key of TOKEN_FREE_KEYS) {
      expect(output[key], `${key} carries no token and must still be rewritten`).not.toBe(source[key]);
    }
    expect(JSON.stringify(output)).not.toMatch(PRIVATE_USE);
  });

  it.each(cases)("locale validation exits 0 with no placeholder issue for the $strategy output", ({ strategy }) => {
    const { dir, original } = auditDir();
    const { path } = apply(strategy, dir, original);
    const { exitCode, reports } = validateWithCli(path, original, dir);

    expect(placeholderIssues(reports), `validator exit ${exitCode}`).toEqual([]);
    expect(exitCode).toBe(0);
    for (const key of Object.keys(readLocale(original))) {
      expect(reportFor(reports, key).valid, `${key} must pass`).toBe(true);
    }
  });

  // The two strategies the audit recorded as rewriting the token. Proves the
  // oracle in the test above still detects the defect, so an empty placeholder
  // issue list is a verdict and not a blind spot.
  it.each(["latine", "elles"] as const)(
    "control: still rejects the audit's recorded %s output for the lost token",
    (strategy) => {
      const { dir, original } = auditDir();
      const path = join(dir, `recorded-${strategy}.json`);
      writeLocale(path, RECORDED_OUTPUT[strategy]);

      const { exitCode, reports } = validateWithCli(path, original, dir);

      expect(exitCode).toBe(1);
      expect(placeholderIssues(reports)).toEqual([
        "binding: [markup-placeholder] Placeholder was not preserved: {usuarios}",
      ]);
    }
  );

  it.each(cases)("preserves every placeholder form under $strategy", ({ strategy }) => {
    const { dir } = auditDir();
    const source = join(dir, "forms-source.json");
    writeLocale(source, PLACEHOLDER_FORMS);
    const { output } = apply(strategy, dir, source);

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
