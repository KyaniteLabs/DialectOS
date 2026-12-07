/**
 * MCP Tools for i18n Operations
 *
 * Provides 6 MCP tools:
 * - detect_missing_keys: Compare two locale files, report missing keys
 * - translate_missing_keys: Translate missing keys from base to target locale
 * - batch_translate_locales: Translate base locale to multiple target dialects
 * - manage_dialect_variants: Create dialect-specific variants
 * - check_formality: Check locale file for formality consistency
 * - apply_gender_neutral: Apply gender-neutral language strategies
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { z } from "zod";
import type {
  SpanishDialect,
  ProviderName,
  I18nEntry,
  FormalityIssue,
  GenderNeutralStrategy,
} from "@dialectos/types";
import { dialectSchema, providerNameSchema, ALL_SPANISH_DIALECTS, DEFAULT_DIALECT } from "@dialectos/types";
import {
  readLocaleFile,
  writeLocaleFile,
  diffLocales,
} from "@dialectos/locale-utils";
import {
  validateJsonPath,
  validateFilePath,
  validateContentLength,
  RateLimiter,
  SecurityError,
  ErrorCode,
  createSafeError,
  MAX_ARRAY_LENGTH,
} from "@dialectos/security";
import {
  ProviderRegistry,
  applyLexicalSubstitution,
  adaptSecondPersonPlural,
} from "@dialectos/providers";
import { ToolResult } from "../lib/types.js";
import { assertGate } from "../lib/translation-gate.js";
import { createProviderRegistry } from "@dialectos/providers";
import type { TranslateOptions } from "@dialectos/types";
import { registerScoredTool } from "./metadata.js";

// ============================================================================
// Types
// ============================================================================

interface DetectMissingKeysParams {
  basePath: string;
  targetPath: string;
}

interface TranslateMissingKeysParams {
  basePath: string;
  targetPath: string;
  dialect?: SpanishDialect;
  provider?: ProviderName;
}

interface BatchTranslateLocalesParams {
  directory: string;
  baseLocale?: string;
  targets: SpanishDialect[];
  provider?: ProviderName;
}

interface ManageDialectVariantsParams {
  sourcePath: string;
  variant: SpanishDialect;
  outputPath?: string;
  /** Explicit opt-in to rewrite sourcePath in place. Defaults to false. */
  overwrite?: boolean;
}

interface CheckFormalityParams {
  localePath: string;
  register?: "formal" | "informal";
}

interface ApplyGenderNeutralParams {
  localePath: string;
  strategy?: GenderNeutralStrategy;
}

// ============================================================================
// Dialect Variant Output Path
// ============================================================================

/**
 * Derive a safe output path for a dialect variant when the caller did not
 * provide one. The source file is never the target: the variant lands next
 * to it. When the source stem is itself a locale code (es.json), the variant
 * becomes the locale code (es-MX.json); otherwise the variant is appended
 * (locale.json -> locale.es-MX.json).
 */
function deriveVariantOutputPath(sourcePath: string, variant: string): string {
  const dir = dirname(sourcePath);
  const stem = basename(sourcePath, ".json");
  const nextStem = /^[a-z]{2}(-[A-Z]{2})?$/.test(stem) ? variant : `${stem}-${variant}`;
  return join(dir, `${nextStem}.json`);
}

/**
 * Render a resolved path for the tool response without leaking local
 * absolute paths: relative to the process cwd when inside it, otherwise
 * just the file name.
 */
function reportPath(resolvedPath: string): string {
  const rel = relative(process.cwd(), resolvedPath);
  if (rel.startsWith("..")) {
    return basename(resolvedPath);
  }
  return rel;
}

// ============================================================================
// Formality Detection Patterns
// ============================================================================

/**
 * Match whole Spanish words. `\b` cannot be used: JavaScript treats
 * accented letters as non-word characters, so `\btú\b` never matches "tú".
 */
function spanishWords(words: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words})(?![\\p{L}\\p{N}_])`, "giu");
}

/**
 * Informal pronouns and verb forms
 */
const INFORMAL_PATTERNS = [
  spanishWords("tú|vos|vosotros|vosotras"),
  spanishWords("estás|vais|tenéis|sois"),
  spanishWords("eres|tienes|vienes|sales|haces|dices|ves|oyes"),
];

/**
 * Formal pronouns. Third-person verbs ("está", "son", "tienen") are not
 * listed: they serve él, ella and ellos as much as usted, so they say
 * nothing about register.
 */
const FORMAL_PATTERNS = [spanishWords("usted|ustedes")];

// ============================================================================
// Gender Neutral Transformations
// ============================================================================

/** Give `target` the casing of `source` (all caps, capitalised, or as is). */
function matchCase(source: string, target: string): string {
  if (source.length > 1 && source === source.toUpperCase()) return target.toUpperCase();
  if (source[0] === source[0].toUpperCase()) return target[0].toUpperCase() + target.slice(1);
  return target;
}

/**
 * Gender-neutral transformation patterns by strategy
 */
const GENDER_NEUTRAL_TRANSFORMS: Record<
  GenderNeutralStrategy,
  Record<string, string>
> = {
  latine: {
    "todos": "todes",
    "todas": "todes",
    "todos y todas": "todes",
    "bienvenidos": "bienvenides",
    "bienvenidas": "bienvenides",
    "usuarios": "usuaries",
    "amigos": "amigues",
    "niños": "niñes",
    "alumnos": "alumnes",
    "profesores": "docentes",
    "trabajadores": "trabajadores",
    "empleados": "empleades",
  },
  elles: {
    "todos": "elles",
    "todas": "elles",
    "todos y todas": "elles",
    "bienvenidos": "bienvenides",
    "bienvenidas": "bienvenides",
    "usuarios": "usuaris",
    "amigos": "amiguis",
    "niños": "niñis",
    "alumnos": "alumnes",
    "profesores": "profesoris",
    "trabajadores": "trabajadores",
    "empleados": "empleados",
  },
  x: {
    "todos": "todxs",
    "todas": "todxs",
    "todos y todas": "todxs",
    "bienvenidos": "bienvenidxs",
    "bienvenidas": "bienvenidxs",
    "usuarios": "usuarixs",
    "amigos": "amigxs",
    "niños": "niñxs",
    "alumnos": "alumnes",
    "profesores": "profesores",
    "trabajadores": "trabajadores",
    "empleados": "empleades",
  },
  descriptive: {
    "todos": "todas y todos",
    "todas": "todas y todos",
    "todos y todas": "todas y todos",
    "bienvenidos": "bienvenidos y bienvenidas",
    "bienvenidas": "bienvenidos y bienvenidas",
    "usuarios": "usuarios y usuarias",
    "amigos": "amigos y amigas",
    "niños": "niños y niñas",
    "alumnos": "alumnos y alumnas",
    "profesores": "profesores y profesoras",
    "trabajadores": "trabajadores y trabajadoras",
    "empleados": "empleados y empleadas",
  },
};

// ============================================================================
// Tool Handlers
// ============================================================================

/**
 * Handle detect_missing_keys tool
 */
async function handleDetectMissingKeys(
  params: DetectMissingKeysParams,
  _registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate paths
    const basePath = validateJsonPath(params.basePath, {
      mustExist: true,
      checkSize: true,
    });
    const targetPath = validateJsonPath(params.targetPath, {
      mustExist: true,
      checkSize: true,
    });

    // Read locale files
    const baseEntries = readLocaleFile(basePath);
    const targetEntries = readLocaleFile(targetPath);

    // Compare locales
    const diff = diffLocales(baseEntries, targetEntries);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            missingInTarget: diff.missingInTarget,
            extraInTarget: diff.extraInTarget,
            commonKeys: diff.commonKeys,
          }),
        },
      ],
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Handle translate_missing_keys tool
 */
async function handleTranslateMissingKeys(
  params: TranslateMissingKeysParams,
  registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate paths
    const basePath = validateJsonPath(params.basePath, {
      mustExist: true,
      checkSize: true,
    });
    const targetPath = validateJsonPath(params.targetPath, {
      mustExist: true,
      checkSize: true,
    });

    // Read locale files
    const baseEntries = readLocaleFile(basePath);
    const targetEntries = readLocaleFile(targetPath);

    // Find missing keys
    const diff = diffLocales(baseEntries, targetEntries);
    const missingKeys = diff.missingInTarget;

    if (missingKeys.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              translatedCount: 0,
              missingKeys: [],
            }),
          },
        ],
      };
    }

    // Get provider
    const provider = params.provider
      ? registry.get(params.provider)
      : registry.getAuto("es", { dialect: params.dialect || "es-ES" });

    // Translate missing keys
    let translatedCount = 0;
    const errors: string[] = [];
    const warnings = new Set<string>();
    const updatedTargetEntries = [...targetEntries];

    for (const key of missingKeys) {
      const baseEntry = baseEntries.find((e) => e.key === key);
      if (!baseEntry) continue;

      try {
        const prepared = registry.prepareRequest(
          provider.name,
          baseEntry.value,
          "en",
          params.dialect || "es-ES",
          { dialect: params.dialect }
        );
        const result = await provider.translate(
          baseEntry.value,
          prepared.sourceLang,
          prepared.targetLang,
          prepared.options
        );
        prepared.warnings.forEach((w) => warnings.add(w));
        // A rejected key stays missing rather than writing a bad string.
        assertGate({ source: baseEntry.value, translated: result.translatedText, dialect: params.dialect || "es-ES" });

        updatedTargetEntries.push({
          key,
          value: result.translatedText,
        });
        translatedCount++;
      } catch (error) {
        const safe = createSafeError(error);
        errors.push(`${key}: ${safe.error}`);
      }
    }

    // Write updated target file
    writeLocaleFile(targetPath, updatedTargetEntries);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            translatedCount,
            missingKeys,
            errors,
            skippedCount: errors.length,
            warnings: [...warnings],
          }),
        },
      ],
      isError: translatedCount === 0 && missingKeys.length > 0 && errors.length > 0,
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Handle batch_translate_locales tool
 */
async function handleBatchTranslateLocales(
  params: BatchTranslateLocalesParams,
  registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate targets array length
    if (params.targets.length > MAX_ARRAY_LENGTH) {
      throw new SecurityError(
        `Cannot exceed ${MAX_ARRAY_LENGTH} target dialects`,
        ErrorCode.VALIDATION_FAILED
      );
    }

    // Validate directory
    const directory = validateFilePath(params.directory);

    // Verify directory exists and is actually a directory
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      throw new SecurityError(
        `Directory does not exist or is not a directory: ${directory}`,
        ErrorCode.INVALID_PATH
      );
    }

    // Determine base locale file
    const baseLocale = params.baseLocale || "en";
    const basePath = join(directory, `${baseLocale}.json`);

    // Read base locale
    const baseEntries = readLocaleFile(basePath);
    const totalKeys = baseEntries.length;

    // Get provider — use first target dialect for dialect-aware selection
    const provider = params.provider
      ? registry.get(params.provider)
      : registry.getAuto("es", { dialect: params.targets[0] || "es-ES" });

    let totalTranslated = 0;
    const errors: string[] = [];
    const warnings = new Set<string>();
    const targets: string[] = [];

    // Translate to each target dialect
    for (const targetDialect of params.targets) {
      try {
        const targetPath = join(directory, `${targetDialect}.json`);

        // Read existing target or create new
        let targetEntries: I18nEntry[] = [];
        try {
          targetEntries = readLocaleFile(targetPath);
        } catch {
          // File doesn't exist, start with empty
        }

        // Find missing keys
        const existingKeys = new Set(targetEntries.map((e) => e.key));
        const missingEntries = baseEntries.filter((e) => !existingKeys.has(e.key));

        // Translate missing keys
        for (const entry of missingEntries) {
          try {
            const prepared = registry.prepareRequest(
              provider.name,
              entry.value,
              "en",
              targetDialect,
              { dialect: targetDialect }
            );
            const result = await provider.translate(
              entry.value,
              prepared.sourceLang,
              prepared.targetLang,
              prepared.options
            );
            prepared.warnings.forEach((w) => warnings.add(w));
            assertGate({ source: entry.value, translated: result.translatedText, dialect: targetDialect });

            targetEntries.push({
              key: entry.key,
              value: result.translatedText,
            });
            totalTranslated++;
          } catch (error) {
            const safe = createSafeError(error);
            errors.push(`${targetDialect}/${entry.key}: ${safe.error}`);
          }
        }

        // Write target file
        writeLocaleFile(targetPath, targetEntries);
        targets.push(targetDialect);
      } catch (error) {
        const safe = createSafeError(error);
        errors.push(`${targetDialect}: ${safe.error}`);
      }
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            totalKeys,
            totalTranslated,
            targets,
            errors,
            warnings: [...warnings],
          }),
        },
      ],
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Handle manage_dialect_variants tool
 *
 * Applies the shared deterministic lexical substitution engine
 * (dialect vocabulary + article gender agreement, e.g. "el ordenador" ->
 * "la computadora", never "el computadora"), then swaps vosotros forms for
 * ustedes forms, as the CLI does.
 *
 * Output handling (data-loss protection): the source file is rewritten only
 * when the caller explicitly sets overwrite to true. By default the adapted
 * copy is written next to the source as <stem>-<variant>.json (or
 * <variant>.json when the source stem is a locale code).
 */
async function handleManageDialectVariants(
  params: ManageDialectVariantsParams,
  _registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate source path
    const sourcePath = validateJsonPath(params.sourcePath, {
      mustExist: true,
      checkSize: true,
    });

    // Read source locale
    const sourceEntries = readLocaleFile(sourcePath);

    // The base dialect has no regional adaptations to apply from a base file
    if (params.variant === DEFAULT_DIALECT) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              adapted: false,
              changes: [],
            }),
          },
        ],
      };
    }

    // Apply adaptations through the shared engine (gender-aware)
    const changes: string[] = [];
    const adaptedEntries = sourceEntries.map((entry) => {
      const original = String(entry.value);
      const adapted = adaptSecondPersonPlural(
        applyLexicalSubstitution(original, params.variant),
        params.variant,
      );
      if (adapted !== original) {
        changes.push(`${entry.key}: ${original} -> ${adapted}`);
      }
      return { ...entry, value: adapted };
    });

    // Resolve the output path. The source is rewritten only on explicit opt-in,
    // including when a caller-supplied outputPath resolves to the same file.
    let outputPath: string;
    if (params.outputPath) {
      outputPath = validateJsonPath(params.outputPath);
    } else if (params.overwrite === true) {
      outputPath = sourcePath;
    } else {
      outputPath = deriveVariantOutputPath(sourcePath, params.variant);
    }
    if (outputPath === sourcePath && params.overwrite !== true) {
      throw new SecurityError(
        "Refusing to rewrite the source file: resolved output path is the source and overwrite is not true",
        ErrorCode.VALIDATION_FAILED,
      );
    }
    writeLocaleFile(outputPath, adaptedEntries);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            adapted: changes.length > 0,
            changes,
            outputPath: reportPath(outputPath),
          }),
        },
      ],
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Handle check_formality tool
 */
async function handleCheckFormality(
  params: CheckFormalityParams,
  _registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate path
    const localePath = validateJsonPath(params.localePath, {
      mustExist: true,
      checkSize: true,
    });

    // Read locale file
    const entries = readLocaleFile(localePath);

    // Determine register to check
    const register = params.register || "formal";

    // Check formality consistency
    const issues: FormalityIssue[] = [];

    for (const entry of entries) {
      const value = entry.value;

      if (register === "formal") {
        // Check for informal patterns in formal register
        for (const pattern of INFORMAL_PATTERNS) {
          const matches = value.match(pattern);
          if (matches) {
            issues.push({
              key: entry.key,
              value,
              suggestion: `Found informal pronoun/verb "${matches[0]}". Use formal form (usted/ustedes) instead.`,
            });
          }
        }
      } else {
        // Check for formal patterns in informal register
        for (const pattern of FORMAL_PATTERNS) {
          const matches = value.match(pattern);
          if (matches) {
            issues.push({
              key: entry.key,
              value,
              suggestion: `Found formal pronoun "${matches[0]}". Use informal form (tú/vos) instead.`,
            });
          }
        }
      }
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            totalKeys: entries.length,
            issues,
          }),
        },
      ],
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

/**
 * Interpolation tokens that must survive every strategy byte-identical. Same set
 * as the CLI validator's placeholder check (packages/cli/src/lib/output-judge.ts
 * extractPlaceholders): {{name}}, %{name}, {name} and :name. Longer brace forms
 * are listed first so `{{name}}` is not matched as a bare `{name}`.
 */
const PLACEHOLDER_PATTERN =
  /\{\{[A-Za-z0-9_.-]+\}\}|%\{[A-Za-z0-9_]+\}|\{[A-Za-z0-9_]+\}|:[A-Za-z][A-Za-z0-9_]*/g;

// Private-use sentinels hold a token's place while the strategy runs. They are
// neither \w nor \p{L}\p{N}_, so `spanishWords` still sees a word boundary on
// both sides and neighbouring words keep transforming.
const PLACEHOLDER_SENTINEL = /\uE000(\d+)\uE001/g;

function maskPlaceholders(value: string): { masked: string; restore: (text: string) => string } {
  const saved: string[] = [];
  const masked = value.replace(PLACEHOLDER_PATTERN, (token) => {
    saved.push(token);
    return `\uE000${saved.length - 1}\uE001`;
  });
  return {
    masked,
    restore: (text: string) =>
      text.replace(PLACEHOLDER_SENTINEL, (sentinel, index: string) => saved[Number(index)] ?? sentinel),
  };
}

/**
 * Handle apply_gender_neutral tool
 */
async function handleApplyGenderNeutral(
  params: ApplyGenderNeutralParams,
  _registry: ProviderRegistry,
  rateLimiter: RateLimiter
): Promise<ToolResult> {
  try {
    // Rate limit check
    await rateLimiter.acquire();

    // Validate path
    const localePath = validateJsonPath(params.localePath, {
      mustExist: true,
      checkSize: true,
    });

    // Read locale file
    const entries = readLocaleFile(localePath);

    // Get strategy
    const strategy = params.strategy || "latine";
    const transforms = GENDER_NEUTRAL_TRANSFORMS[strategy];

    if (!transforms) {
      throw new SecurityError(
        `Invalid gender-neutral strategy: ${strategy}`,
        ErrorCode.INVALID_INPUT
      );
    }

    // Apply transformations in one pass, longest phrase first, so a
    // replacement is never matched again ("todos" -> "todas y todos" must
    // not then turn its own "todas" into "todas y todos").
    // Already-paired phrases ("todas y todos") map to themselves, so a second
    // run leaves them alone instead of pairing them again.
    const table: Record<string, string> = { ...transforms };
    for (const target of Object.values(transforms)) {
      if (target.includes(" ") && !(target in table)) table[target] = target;
    }
    const sources = Object.keys(table).sort((a, b) => b.length - a.length);
    const regex = spanishWords(
      sources.map((src) => src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    );
    const changes: string[] = [];
    const adaptedEntries = entries.map((entry) => {
      // Interpolation tokens are masked before the strategy runs and restored
      // verbatim afterwards, so `{usuarios}` is never rewritten to `{usuaries}`.
      const { masked, restore } = maskPlaceholders(entry.value);
      const newValue = restore(
        masked.replace(regex, (match: string) => {
          const target = table[match.toLowerCase()];
          if (target === undefined || target === match.toLowerCase()) return match;
          changes.push(`${entry.key}: ${match} -> ${target}`);
          return matchCase(match, target);
        }),
      );
      return { ...entry, value: newValue };
    });

    // Write back only when something changed. writeLocaleFile replaces the
    // file (new inode, mode reset to 0o644, re-serialized JSON), so an
    // unchanged rewrite would still be an effect and would break the
    // idempotentHint this tool advertises.
    if (changes.length > 0) {
      writeLocaleFile(localePath, adaptedEntries);
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            adapted: changes.length > 0,
            changes,
          }),
        },
      ],
    };
  } catch (error) {
    const safeError = createSafeError(error);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: safeError.code,
            message: safeError.error,
          }),
        },
      ],
      isError: true,
    };
  }
}

// ============================================================================
// Tool Registration
// ============================================================================

/**
 * Register all i18n tools with the MCP server
 */
export function registerI18nTools(
  server: McpServer,
  options: { registry?: ProviderRegistry; rateLimiter?: RateLimiter } = {}
): void {
  // Create registry if not provided
  const registry = options.registry || createProviderRegistry();

  // Create rate limiter if not provided
  const rateLimiter = options.rateLimiter || new RateLimiter(60, 60000);

  // Register detect_missing_keys tool
  registerScoredTool(
    server,
    "detect_missing_keys",
    {
      title: "Detect missing locale keys",
      description:
        "Compare a base JSON locale file against a target JSON locale file and return keys present in the base but absent from the target. Reads both files only; it does not translate, create, or modify locale files.",
      inputSchema: {
        basePath: z.string().min(1).describe("Absolute or workspace-relative path to the complete base JSON locale file, such as locales/en.json."),
        targetPath: z.string().min(1).describe("Absolute or workspace-relative path to the target JSON locale file to audit, such as locales/es-MX.json."),
      },
      annotations: {
        title: "Detect missing locale keys",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      return handleDetectMissingKeys(params as DetectMissingKeysParams, registry, rateLimiter);
    }
  );

  // Register translate_missing_keys tool
  registerScoredTool(
    server,
    "translate_missing_keys",
    {
      title: "Translate missing locale keys",
      description:
        "Fill a target JSON locale file with translated values for keys that exist in the base locale but are missing from the target. Reads both files and writes the updated target file; existing target keys are preserved.",
      inputSchema: {
        basePath: z.string().min(1).describe("Path to the source JSON locale file that contains the canonical key set and source-language values."),
        targetPath: z.string().min(1).describe("Path to the JSON locale file to update with translated missing keys. This file may be modified in place."),
        dialect: dialectSchema.optional().describe("Target Spanish dialect code. Defaults to es-ES when omitted; examples include es-MX, es-AR, and es-CO."),
        provider: providerNameSchema.optional().describe("Translation provider to use. Omit for automatic provider selection; valid values include llm, deepl, libre, and mymemory."),
      },
      annotations: {
        title: "Translate missing locale keys",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      return handleTranslateMissingKeys(params as TranslateMissingKeysParams, registry, rateLimiter);
    }
  );

  // Register batch_translate_locales tool
  registerScoredTool(
    server,
    "batch_translate_locales",
    {
      title: "Batch translate locale files",
      description:
        "Create or update multiple Spanish JSON locale files from one base locale file in a directory. For each target dialect it writes <dialect>.json, preserves existing translated keys, translates only missing keys, and returns per-target errors without deleting files.",
      inputSchema: {
        directory: z.string().min(1).describe("Directory containing locale JSON files. The base file is read from this directory and target files are written here."),
        baseLocale: z.string().min(1).optional().describe("Base locale filename without .json. Defaults to en, so the default source file is en.json."),
        targets: z.array(z.string().refine((v) => ALL_SPANISH_DIALECTS.includes(v as SpanishDialect), {
          message: "Invalid Spanish dialect code",
        })).min(1).max(MAX_ARRAY_LENGTH).describe("One or more target Spanish dialect codes to generate or update, such as es-MX, es-AR, or es-CO."),
        provider: providerNameSchema.optional().describe("Translation provider to use for all targets. Omit for automatic provider selection; valid values include llm, deepl, libre, and mymemory."),
      },
      annotations: {
        title: "Batch translate locale files",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      return handleBatchTranslateLocales(params as BatchTranslateLocalesParams, registry, rateLimiter);
    }
  );

  // Register manage_dialect_variants tool
  registerScoredTool(
    server,
    "manage_dialect_variants",
    {
      title: "Create dialect locale variant",
      description:
        "Apply deterministic regional vocabulary substitutions (with article gender agreement, e.g. el ordenador -> la computadora) to a JSON locale file for a specific Spanish dialect. Writes the adapted locale to outputPath when provided; without outputPath it writes a sibling variant file (<stem>-<variant>.json, or <variant>.json when the source stem is a locale code) and never touches the source. The source file is rewritten in place only when overwrite is explicitly set to true. An outputPath that resolves to the source file is refused unless overwrite is true.",
      inputSchema: {
        sourcePath: z.string().min(1).describe("Path to the source JSON locale file whose string values should be adapted. The source is never modified unless overwrite is true."),
        variant: z.string().refine((v) => ALL_SPANISH_DIALECTS.includes(v as SpanishDialect), {
          message: "Invalid Spanish dialect variant",
        }).describe("Target Spanish dialect variant for regional vocabulary adaptation, such as es-MX, es-AR, or es-CO."),
        outputPath: z.string().min(1).optional().describe("Destination JSON file for the adapted locale. When omitted, a sibling variant file is written next to the source instead of overwriting it."),
        overwrite: z.boolean().optional().describe("Explicit opt-in to rewrite sourcePath in place. Destructive: destroys the base locale, which breaks multi-variant workflows. Defaults to false."),
      },
      annotations: {
        title: "Create dialect locale variant",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      return handleManageDialectVariants(params as ManageDialectVariantsParams, registry, rateLimiter);
    }
  );

  // Register check_formality tool
  registerScoredTool(
    server,
    "check_formality",
    {
      title: "Check locale formality",
      description:
        "Audit a JSON locale file for Spanish register consistency by flagging informal tú/vos patterns in formal copy or usted patterns in informal copy. Reads the locale file and returns issue objects; it does not rewrite text.",
      inputSchema: {
        localePath: z.string().min(1).describe("Path to the JSON locale file to inspect for formality issues."),
        register: z.enum(["formal", "informal"]).optional().describe("Expected register for the locale copy. Defaults to formal when omitted."),
      },
      annotations: {
        title: "Check locale formality",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      return handleCheckFormality(params as CheckFormalityParams, registry, rateLimiter);
    }
  );

  // Register apply_gender_neutral tool
  registerScoredTool(
    server,
    "apply_gender_neutral",
    {
      title: "Apply gender-neutral locale language",
      description:
        "Rewrite a JSON locale file using one gender-neutral Spanish strategy. This modifies the locale file in place and returns a count of changed entries; it does not call a translation provider. A run that changes nothing leaves the file untouched, so repeating a call is safe. Interpolation tokens such as {name}, %{name}, {{name}} and :name are left byte-identical.",
      inputSchema: {
        localePath: z.string().min(1).describe("Path to the JSON locale file to adapt in place."),
        strategy: z.enum(["latine", "elles", "x", "descriptive"]).optional().describe("Gender-neutral strategy. Defaults to latine; options are latine, elles, x, and descriptive."),
      },
      annotations: {
        title: "Apply gender-neutral locale language",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      return handleApplyGenderNeutral(params as ApplyGenderNeutralParams, registry, rateLimiter);
    }
  );
}
