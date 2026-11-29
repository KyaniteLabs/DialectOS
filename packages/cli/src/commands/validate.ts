import { promises as fs } from "node:fs";
import { validateFilePath } from "@dialectos/security";
import type { SpanishDialect, SourceLanguage, ValidationReport } from "@dialectos/types";
import { validateTranslation } from "../lib/validate-translation.js";
import { loadGlossary } from "../lib/glossary-enforcement.js";
import { loadProtectedTokens } from "../lib/token-protection.js";
import { writeOutput } from "../lib/output.js";
import { assertKnownDialect } from "../lib/assert-known-dialect.js";
import { detectSourceLanguage } from "../lib/source-language.js";

export interface ValidateOptions {
  sourceFile?: string;
  translatedFile?: string;
  dialect: SpanishDialect;
  glossaryFile?: string;
  protectTokens?: string;
  format: "text" | "json";
  strict: boolean;
  locale?: string;
  localeBase?: string;
  /**
   * Language of the source text. `undefined` (the default) infers it: an
   * English source keeps the EN→ES checks, a Spanish source is read as a
   * same-language adaptation where an unchanged value is valid.
   */
  sourceLanguage?: SourceLanguage;
}

async function readFileContent(path: string): Promise<string> {
  const validatedPath = validateFilePath(path);
  return fs.readFile(validatedPath, "utf-8");
}

/** Printed whenever the source was read as Spanish, so a PASS is never mistaken for the EN→ES verdict. */
const SAME_LANGUAGE_NOTE =
  "Source language: es (same-language adaptation: a value identical to its base is valid)";

export function formatTextReport(report: ValidationReport): string {
  const lines: string[] = [];
  const status = report.valid ? "PASS" : "FAIL";

  lines.push(`Validation: ${status} (dialect: ${report.dialect})`);
  // The quality score averages five component checks; the output judge, idiom
  // and dialect checks can fail a translation the score still rates highly.
  // Never print a bare high score next to a FAIL.
  const scoreNote = report.valid
    ? ""
    : ` (component average only; failed on ${report.blockingIssues.length} blocking issue(s) below)`;
  lines.push(`Quality score: ${report.qualityScore.score}/100${scoreNote}`);
  lines.push(`  Token integrity: ${(report.qualityScore.tokenIntegrity * 100).toFixed(0)}%`);
  lines.push(`  Glossary fidelity: ${(report.qualityScore.glossaryFidelity * 100).toFixed(0)}%`);
  lines.push(`  Structure integrity: ${report.qualityScore.structureIntegrity === 1 ? "pass" : "fail"}`);
  lines.push(`  Semantic similarity: ${(report.qualityScore.semanticSimilarity * 100).toFixed(0)}%`);
  lines.push(`  Lexical compliance: ${(report.qualityScore.lexicalCompliance * 100).toFixed(0)}%`);

  lines.push(`Semantic check: ${report.semanticCheck.passed ? "pass" : "fail"} (score: ${(report.semanticCheck.finalScore * 100).toFixed(0)}%)`);
  if (report.semanticCheck.negationDropped) {
    lines.push("  WARNING: Negation was dropped in translation");
  }
  if (report.sourceLanguage === "es") {
    lines.push(SAME_LANGUAGE_NOTE);
  }

  if (report.structureValidation) {
    lines.push(`Structure validation: ${report.structureValidation.valid ? "pass" : "fail"}`);
    for (const v of report.structureValidation.violations) {
      lines.push(`  - ${v}`);
    }
  }

  if (report.lexicalCompliance.violations.length > 0) {
    lines.push("Lexical violations:");
    for (const v of report.lexicalCompliance.violations) {
      lines.push(`  - ${v}`);
    }
  }

  if (report.outputJudge.issues.length > 0) {
    lines.push(`Output judge: ${report.outputJudge.blockingIssues.length} blocking, ${report.outputJudge.issues.length} total`);
    for (const issue of report.outputJudge.issues) {
      lines.push(`  - [${issue.severity}] ${issue.message}`);
    }
  }

  return lines.join("\n");
}

export async function executeValidate(
  sourceText: string | undefined,
  translatedText: string | undefined,
  options: ValidateOptions
): Promise<void> {
  const dialect = assertKnownDialect(options.dialect);
  const { format, strict } = options;

  // Load glossary
  const glossary = await loadGlossary(options.glossaryFile);

  // Load protected tokens
  const protectedTokens = options.protectTokens
    ? await loadProtectedTokens(options.protectTokens)
    : [] as string[];

  // Locale file validation mode
  if (options.locale) {
    await executeLocaleValidation(options, glossary?.mappings || {}, protectedTokens);
    return;
  }

  // Read source content
  let source = sourceText ?? "";
  if (options.sourceFile) {
    source = await readFileContent(options.sourceFile);
  }

  // Read translated content
  let translated = translatedText ?? "";
  if (options.translatedFile) {
    translated = await readFileContent(options.translatedFile);
  }

  if (!translated) {
    throw new Error("No translated content provided. Use --translated-file or pass text as argument.");
  }

  // Detect markdown
  const isMarkdown = options.sourceFile?.endsWith(".md") || options.translatedFile?.endsWith(".md") || false;

  const sourceLanguage = options.sourceLanguage ?? detectSourceLanguage(source);
  const report = validateTranslation({
    source,
    translated,
    dialect,
    protectedTokens,
    glossary: glossary?.mappings || {},
    isMarkdown,
    sourceLanguage,
  });

  if (format === "json") {
    writeOutput(JSON.stringify(report, null, 2));
  } else {
    writeOutput(formatTextReport(report));
  }

  // Determine exit behavior
  const shouldFail = strict
    ? report.outputJudge.issues.length > 0 || !report.valid
    : report.outputJudge.blockingIssues.length > 0 || !report.valid;

  if (shouldFail) {
    // stderr, so `--format json` stdout stays parseable.
    process.stderr.write(`\nValidation failed with ${report.blockingIssues.length} blocking issue(s).\n`);
    process.exit(1);
  }
}

async function executeLocaleValidation(
  options: ValidateOptions,
  glossaryMappings: Record<string, string>,
  protectedTokens: string[]
): Promise<void> {
  const { locale, localeBase, dialect, format, strict } = options;
  if (!locale) return;

  const localeContent = await readFileContent(locale);
  const localeData = JSON.parse(localeContent) as Record<string, string>;
  const baseContent = localeBase ? await readFileContent(localeBase) : "";
  const baseData = baseContent ? JSON.parse(baseContent) as Record<string, string> : {} as Record<string, string>;

  // The base file's values are the source text. Read them as Spanish when that
  // is what they are: a gender-neutral or dialect rewrite legitimately leaves
  // keys identical to their base. Without a base file the source is the key
  // name, an English identifier, so the EN→ES checks apply unless stated.
  const sourceLanguage = options.sourceLanguage
    ?? (localeBase ? detectSourceLanguage(Object.values(baseData).join("\n")) : "en");

  const reports: Array<{ key: string; report: ValidationReport }> = [];
  let anyBlocking = false;

  for (const [key, value] of Object.entries(localeData)) {
    const source = baseData[key] || key;
    const report = validateTranslation({
      source,
      translated: value,
      dialect,
      protectedTokens,
      glossary: glossaryMappings,
      isMarkdown: false,
      sourceLanguage,
    });
    reports.push({ key, report });
    const failsKey = strict
      ? !report.valid || report.outputJudge.issues.length > 0
      : !report.valid;
    if (failsKey) anyBlocking = true;
  }

  if (format === "json") {
    writeOutput(JSON.stringify(reports, null, 2) + "\n");
  } else {
    const total = reports.length;
    const passed = reports.filter((r) => r.report.valid).length;
    const lines = [`Locale validation: ${passed}/${total} keys passed for ${dialect}`];
    if (sourceLanguage === "es") {
      lines.push(SAME_LANGUAGE_NOTE);
    }
    for (const { key, report } of reports) {
      if (!report.valid) {
        lines.push(`  [FAIL] ${key}:`);
        for (const issue of report.blockingIssues) {
          lines.push(`    - ${issue}`);
        }
      }
    }
    writeOutput(lines.join("\n") + "\n");
  }

  if (anyBlocking) {
    process.exit(1);
  }
}
