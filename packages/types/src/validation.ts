import type { SpanishDialect } from "./index.js";

export interface ValidationReport {
  valid: boolean;
  dialect: SpanishDialect;
  /**
   * Language the source was read as (see SourceLanguage). `es` means a
   * same-language adaptation was checked, where an unchanged value is correct.
   */
  sourceLanguage?: SourceLanguage;
  qualityScore: {
    score: number;
    tokenIntegrity: number;
    glossaryFidelity: number;
    structureIntegrity: number;
    semanticSimilarity: number;
    lexicalCompliance: number;
  };
  semanticCheck: {
    finalScore: number;
    primaryScore: number;
    passed: boolean;
    negationDropped: boolean;
  };
  lexicalCompliance: {
    passed: boolean;
    score: number;
    violations: string[];
  };
  dialectCompliance: {
    passed: boolean;
    score: number;
    violations: Array<{
      concept: string;
      expectedTerm: string;
      foundTerm: string;
      severity: "error" | "warning";
      message: string;
    }>;
    checkedConcepts: number;
  };
  outputJudge: {
    issues: Array<{
      category: string;
      severity: "critical" | "major" | "minor" | "info";
      message: string;
    }>;
    blockingIssues: Array<{
      category: string;
      severity: "critical" | "major" | "minor" | "info";
      message: string;
    }>;
  };
  /** Second-person address forms: tú/vos agreement and vosotros outside Spain. */
  addressForms?: {
    passed: boolean;
    violations: Array<{ kind: string; found: string; expected?: string; message: string }>;
  };
  idiomCheck: {
    passed: boolean;
    literalTraps: string[];
  };
  structureValidation?: {
    valid: boolean;
    violations: string[];
  };
  blockingIssues: string[];
  timestamp: string;
}

/**
 * Language of the source text a translation is checked against.
 *
 * - `en` (default): English translated into Spanish. A value identical to its
 *   source is the common "model returned the source unchanged" failure.
 * - `es`: a same-language adaptation of Spanish (gender-neutral rewording,
 *   dialect variant). A key left identical to its base is correct there, and
 *   the identical-text penalty does not apply.
 */
export type SourceLanguage = "en" | "es";

export interface ValidateTranslationOptions {
  source: string;
  translated: string;
  dialect: SpanishDialect;
  protectedTokens?: string[];
  glossary?: Record<string, string>;
  isMarkdown?: boolean;
  /** Defaults to `en`: the source is English and the output must be Spanish. */
  sourceLanguage?: SourceLanguage;
}
