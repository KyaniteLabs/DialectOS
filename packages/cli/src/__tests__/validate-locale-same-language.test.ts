/**
 * `dialectos validate --locale <file> --locale-base <base>` on a file whose base
 * is Spanish: a same-language adaptation, where a key identical to its base is
 * correct.
 *
 * Before: the validator scored every unchanged key `Semantic quality below
 * threshold: 0%` (the EN→ES "model returned the source unchanged" rule) and
 * exited 1, so the exit code could not gate gender-neutral or dialect work.
 * `validate(original) --locale-base original` failed 3 of 3 keys.
 *
 * Through the built binary (packages/cli/dist/cli.js; run `pnpm build` first),
 * on a byte-identical copy of the audit row-34 fixture.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ValidationReport } from "@dialectos/types";

type Locale = Record<string, string>;
type CliValidation = { exitCode: number; reports: Array<{ key: string; report: ValidationReport }> };

const FIXTURE = fileURLToPath(
  new URL("../../../mcp/src/__tests__/fixtures/gender-neutral/original-synthetic-input.json", import.meta.url)
);
const FIXTURE_SHA256 = "e833d879e943be82020e9ec015600297242941c29e691df03cafada4edaca2f4";
const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const CLI_TIMEOUT_MS = 60_000;
const SEMANTIC_ZERO = "Semantic quality below threshold: 0%";

const ENGLISH_BASE: Locale = {
  greeting: "Welcome, everyone.",
  notice: "Notice for {users}.",
};

const SPANISH_BASE: Locale = {
  greeting: "Bienvenidos, todos.",
  binding: "Aviso para {usuarios}.",
  plain: "Usuarios y amigos.",
};

/** Files that must keep failing, with the blocking issue that proves why. */
const NEGATIVE: Array<{ name: string; base: Locale; out: Locale; args: string[]; expectIssue: RegExp }> = [
  {
    name: "English left untranslated (English base, unchanged, language inferred)",
    base: ENGLISH_BASE,
    out: ENGLISH_BASE,
    args: [],
    expectIssue: /Semantic quality below threshold/,
  },
  {
    name: "explicit --source-lang en on a Spanish file",
    base: SPANISH_BASE,
    out: SPANISH_BASE,
    args: ["--source-lang", "en"],
    expectIssue: /Semantic quality below threshold/,
  },
  {
    name: "placeholder lost in a same-language file",
    base: SPANISH_BASE,
    out: { ...SPANISH_BASE, binding: "Aviso para {usuaries}." },
    args: [],
    expectIssue: /Placeholder was not preserved: \{usuarios\}/,
  },
  {
    name: "negation dropped in a same-language file",
    base: { notice: "No compartir." },
    out: { notice: "Compartir." },
    args: [],
    expectIssue: /Negation was dropped in translation/,
  },
];

describe("validate --locale on a Spanish base (same-language adaptation)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** /tmp is on the product's test-mode allow list (security getAllowedDirs). */
  function newDir(): string {
    const dir = mkdtempSync(join("/tmp", "dialectos-validate-same-language-"));
    dirs.push(dir);
    return dir;
  }

  function writeLocale(dir: string, name: string, locale: Locale): string {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(locale, null, 2) + "\n");
    return path;
  }

  function validate(localePath: string, basePath: string, extra: string[] = []): CliValidation {
    if (!existsSync(CLI)) throw new Error(`CLI not built at ${CLI}; run \`pnpm build\` first`);
    const run = spawnSync(
      process.execPath,
      [CLI, "validate", "--locale", localePath, "--locale-base", basePath, "--dialect", "es-MX", "--format", "json", ...extra],
      { cwd: dirname(localePath), encoding: "utf8", timeout: CLI_TIMEOUT_MS }
    );
    if (run.error) throw run.error;
    if (run.signal) throw new Error(`validator killed by ${run.signal}`);
    if (!run.stdout.trim()) throw new Error(`validator exit ${run.status} with no report: ${run.stderr}`);
    return { exitCode: run.status ?? -1, reports: JSON.parse(run.stdout) as CliValidation["reports"] };
  }

  it("uses the audit's fixture byte for byte", () => {
    expect(createHash("sha256").update(readFileSync(FIXTURE)).digest("hex")).toBe(FIXTURE_SHA256);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8")) as Locale).toEqual(SPANISH_BASE);
  });

  it("identity file: exits 0 with zero blocking issues and reads the source as Spanish", () => {
    const dir = newDir();
    const original = join(dir, "original.json");
    copyFileSync(FIXTURE, original);

    const { exitCode, reports } = validate(original, original);

    expect(exitCode).toBe(0);
    expect(reports.map((r) => r.key).sort()).toEqual(["binding", "greeting", "plain"]);
    for (const { key, report } of reports) {
      expect(report.valid, key).toBe(true);
      expect(report.blockingIssues, key).toEqual([]);
      expect(report.sourceLanguage, key).toBe("es");
      expect(report.qualityScore.semanticSimilarity, key).toBe(1);
    }
    expect(JSON.stringify(reports)).not.toContain(SEMANTIC_ZERO);
  });

  it("text format reports the same verdict", () => {
    const dir = newDir();
    const original = join(dir, "original.json");
    copyFileSync(FIXTURE, original);
    const run = spawnSync(process.execPath, [CLI, "validate", "--locale", original, "--locale-base", original, "--dialect", "es-MX"], {
      cwd: dir,
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
    });
    if (run.error) throw run.error;

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Locale validation: 3/3 keys passed");
    expect(run.stdout).toContain("Source language: es");
    expect(run.stdout).not.toContain(SEMANTIC_ZERO);
  });

  it("--source-lang es states what the detector infers", () => {
    const dir = newDir();
    const original = join(dir, "original.json");
    copyFileSync(FIXTURE, original);

    const { exitCode, reports } = validate(original, original, ["--source-lang", "es"]);

    expect(exitCode).toBe(0);
    expect(reports.every((r) => r.report.sourceLanguage === "es")).toBe(true);
  });

  it("rejects an unknown --source-lang instead of guessing", () => {
    const dir = newDir();
    const original = join(dir, "original.json");
    copyFileSync(FIXTURE, original);
    const run = spawnSync(
      process.execPath,
      [CLI, "validate", "--locale", original, "--locale-base", original, "--dialect", "es-MX", "--source-lang", "fr"],
      { cwd: dir, encoding: "utf8", timeout: CLI_TIMEOUT_MS }
    );
    if (run.error) throw run.error;

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Unsupported --source-lang");
  });

  it.each(NEGATIVE.map((c) => ({ ...c })))("still exits 1: $name", ({ base, out, args, expectIssue }) => {
    const dir = newDir();
    const basePath = writeLocale(dir, "base.json", base);
    const outPath = writeLocale(dir, "out.json", out);

    const { exitCode, reports } = validate(outPath, basePath, args);

    expect(exitCode).toBe(1);
    expect(reports.some((r) => r.report.blockingIssues.some((issue) => expectIssue.test(issue)))).toBe(true);
  });
});
