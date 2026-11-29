/**
 * i18n apply-gender-neutral command handler
 * Applies gender-neutral language strategies to locale files
 */

import type { I18nEntry, GenderNeutralStrategy, VariantResult } from "@dialectos/types";
import { readLocaleFile, writeLocaleFile } from "@dialectos/locale-utils";
import { validateFilePath } from "@dialectos/security";

/**
 * Options for the apply-gender-neutral command
 */
export interface ApplyGenderNeutralOptions {
  /** Path to locale file */
  locale: string;
  /** Gender-neutral strategy to apply */
  strategy: GenderNeutralStrategy;
}

/**
 * Common gendered nouns that should be transformed
 * These are high-frequency words that commonly appear in i18n files
 * IMPORTANT: Order matters - more specific words must come before general patterns
 */
const COMMON_GENDERED_WORDS: Record<
  GenderNeutralStrategy,
  Array<{ from: RegExp; to: string }>
> = {
  latine: [
    { from: /\btodos\b/g, to: "todes" },
    { from: /\bTodos\b/g, to: "Todes" },
    { from: /\bTODOS\b/g, to: "TODES" },
    { from: /\btodas\b/g, to: "todes" },
    { from: /\bTodas\b/g, to: "Todes" },
    { from: /\bTODAS\b/g, to: "TODES" },
    { from: /\bbienvenidos\b/g, to: "bienvenides" },
    { from: /\bBienvenidos\b/g, to: "Bienvenides" },
    { from: /\bBIENVENIDOS\b/g, to: "BIENVENIDES" },
    { from: /\bbienvenidas\b/g, to: "bienvenides" },
    { from: /\bBienvenidas\b/g, to: "Bienvenides" },
    { from: /\bBIENVENIDAS\b/g, to: "BIENVENIDES" },
    { from: /\bamigos\b/g, to: "amigues" },
    { from: /\bAmigos\b/g, to: "Amigues" },
    { from: /\bAMIGOS\b/g, to: "AMIGUES" },
    { from: /\bamigas\b/g, to: "amigues" },
    { from: /\bAmigas\b/g, to: "Amigues" },
    { from: /\bAMIGAS\b/g, to: "AMIGUES" },
    { from: /\bcompañeros\b/g, to: "compañeres" },
    { from: /\bCompañeros\b/g, to: "Compañeres" },
    { from: /\bCOMPANEROS\b/g, to: "COMPANERES" },
    { from: /\bcompañeras\b/g, to: "compañeres" },
    { from: /\bCompañeras\b/g, to: "Compañeres" },
    { from: /\bCOMPANERAS\b/g, to: "COMPANERES" },
    { from: /\bniños\b/g, to: "niñes" },
    { from: /\bNiños\b/g, to: "Niñes" },
    { from: /\bNIÑOS\b/g, to: "NIÑES" },
    { from: /\bniñas\b/g, to: "niñes" },
    { from: /\bNiñas\b/g, to: "Niñes" },
    { from: /\bNIÑAS\b/g, to: "NIÑES" },
    { from: /\busuarios\b/g, to: "usuaries" },
    { from: /\bUsuarios\b/g, to: "Usuaries" },
    { from: /\bUSUARIOS\b/g, to: "USUARIES" },
    { from: /\busuarias\b/g, to: "usuaries" },
    { from: /\bUsuarias\b/g, to: "Usuaries" },
    { from: /\bUSUARIAS\b/g, to: "USUARIES" },
  ],

  elles: [
    // Singular forms
    { from: /\btodo\b/g, to: "elle" },
    { from: /\bTodo\b/g, to: "Elle" },
    { from: /\bTODO\b/g, to: "ELLE" },
    { from: /\btoda\b/g, to: "elle" },
    { from: /\bToda\b/g, to: "Elle" },
    { from: /\bTODA\b/g, to: "ELLE" },
    { from: /\bbienvenido\b/g, to: "bienvenide" },
    { from: /\bBienvenido\b/g, to: "Bienvenide" },
    { from: /\bBIENVENIDO\b/g, to: "BIENVENIDE" },
    { from: /\bbienvenida\b/g, to: "bienvenide" },
    { from: /\bBienvenida\b/g, to: "Bienvenide" },
    { from: /\bBIENVENIDA\b/g, to: "BIENVENIDE" },
    { from: /\bamigo\b/g, to: "amigue" },
    { from: /\bAmigo\b/g, to: "Amigue" },
    { from: /\bAMIGO\b/g, to: "AMIGUE" },
    { from: /\bamiga\b/g, to: "amigue" },
    { from: /\bAmiga\b/g, to: "Amigue" },
    { from: /\bAMIGA\b/g, to: "AMIGUE" },
    { from: /\bcompañero\b/g, to: "compañere" },
    { from: /\bCompañero\b/g, to: "Compañere" },
    { from: /\bCOMPANERO\b/g, to: "COMPANERE" },
    { from: /\bcompañera\b/g, to: "compañere" },
    { from: /\bCompañera\b/g, to: "Compañere" },
    { from: /\bCOMPANERA\b/g, to: "COMPANERE" },
    { from: /\bniño\b/g, to: "niñe" },
    { from: /\bNiño\b/g, to: "Niñe" },
    { from: /\bNIÑO\b/g, to: "NIÑE" },
    { from: /\bniña\b/g, to: "niñe" },
    { from: /\bNiña\b/g, to: "Niñe" },
    { from: /\bNIÑA\b/g, to: "NIÑE" },
    { from: /\busuario\b/g, to: "usuarie" },
    { from: /\bUsuario\b/g, to: "Usuarie" },
    { from: /\bUSUARIO\b/g, to: "USUARIE" },
    { from: /\busuaria\b/g, to: "usuarie" },
    { from: /\bUsuaria\b/g, to: "Usuarie" },
    { from: /\bUSUARIA\b/g, to: "USUARIE" },
    // Plural forms
    { from: /\btodos\b/g, to: "elles" },
    { from: /\bTodos\b/g, to: "Elles" },
    { from: /\bTODOS\b/g, to: "ELLES" },
    { from: /\btodas\b/g, to: "elles" },
    { from: /\bTodas\b/g, to: "Elles" },
    { from: /\bTODAS\b/g, to: "ELLES" },
    { from: /\bbienvenidos\b/g, to: "bienvenides" },
    { from: /\bBienvenidos\b/g, to: "Bienvenides" },
    { from: /\bBIENVENIDOS\b/g, to: "BIENVENIDES" },
    { from: /\bbienvenidas\b/g, to: "bienvenides" },
    { from: /\bBienvenidas\b/g, to: "Bienvenides" },
    { from: /\bBIENVENIDAS\b/g, to: "BIENVENIDES" },
    { from: /\bamigos\b/g, to: "amigues" },
    { from: /\bAmigos\b/g, to: "Amigues" },
    { from: /\bAMIGOS\b/g, to: "AMIGUES" },
    { from: /\bamigas\b/g, to: "amigues" },
    { from: /\bAmigas\b/g, to: "Amigues" },
    { from: /\bAMIGAS\b/g, to: "AMIGUES" },
    { from: /\bcompañeros\b/g, to: "compañeres" },
    { from: /\bCompañeros\b/g, to: "Compañeres" },
    { from: /\bCOMPANEROS\b/g, to: "COMPANERES" },
    { from: /\bcompañeras\b/g, to: "compañeres" },
    { from: /\bCompañeras\b/g, to: "Compañeres" },
    { from: /\bCOMPANERAS\b/g, to: "COMPANERES" },
    { from: /\bniños\b/g, to: "niñes" },
    { from: /\bNiños\b/g, to: "Niñes" },
    { from: /\bNIÑOS\b/g, to: "NIÑES" },
    { from: /\bniñas\b/g, to: "niñes" },
    { from: /\bNiñas\b/g, to: "Niñes" },
    { from: /\bNIÑAS\b/g, to: "NIÑES" },
    { from: /\busuarios\b/g, to: "usuaries" },
    { from: /\bUsuarios\b/g, to: "Usuaries" },
    { from: /\bUSUARIOS\b/g, to: "USUARIES" },
    { from: /\busuarias\b/g, to: "usuaries" },
    { from: /\bUsuarias\b/g, to: "Usuaries" },
    { from: /\bUSUARIAS\b/g, to: "USUARIES" },
  ],

  x: [
    { from: /\btodos\b/g, to: "todxs" },
    { from: /\bTodos\b/g, to: "Todxs" },
    { from: /\bTODOS\b/g, to: "TODXS" },
    { from: /\btodas\b/g, to: "todxs" },
    { from: /\bTodas\b/g, to: "Todxs" },
    { from: /\bTODAS\b/g, to: "TODXS" },
    { from: /\bbienvenidos\b/g, to: "bienvenidxs" },
    { from: /\bBienvenidos\b/g, to: "Bienvenidxs" },
    { from: /\bBIENVENIDOS\b/g, to: "BIENVENIDXS" },
    { from: /\bbienvenidas\b/g, to: "bienvenidxs" },
    { from: /\bBienvenidas\b/g, to: "Bienvenidxs" },
    { from: /\bBIENVENIDAS\b/g, to: "BIENVENIDXS" },
    { from: /\bamigos\b/g, to: "amigxs" },
    { from: /\bAmigos\b/g, to: "Amigxs" },
    { from: /\bAMIGOS\b/g, to: "AMIGXS" },
    { from: /\bamigas\b/g, to: "amigxs" },
    { from: /\bAmigas\b/g, to: "Amigxs" },
    { from: /\bAMIGAS\b/g, to: "AMIGXS" },
  ],

  descriptive: [
    // Only include masculine forms - they will be expanded to "feminine y masculine"
    { from: /\btodos\b/g, to: "todas y todos" },
    { from: /\bTodos\b/g, to: "Todas y todos" },
    { from: /\bTODOS\b/g, to: "TODAS Y TODOS" },
    { from: /\bbienvenidos\b/g, to: "bienvenidas y bienvenidos" },
    { from: /\bBienvenidos\b/g, to: "Bienvenidas y bienvenidos" },
    { from: /\bBIENVENIDOS\b/g, to: "BIENVENIDAS Y BIENVENIDOS" },
    { from: /\bamigos\b/g, to: "amigas y amigos" },
    { from: /\bAmigos\b/g, to: "Amigas y amigos" },
    { from: /\bAMIGOS\b/g, to: "AMIGAS Y AMIGOS" },
  ],
};

/**
 * Interpolation tokens that must survive every strategy byte-identical: the
 * same set the validator checks (output-judge.ts extractPlaceholders) and the
 * MCP handler masks (packages/mcp/src/tools/i18n.ts). Longer brace forms come
 * first so `{{name}}` is not matched as a bare `{name}`.
 */
const PLACEHOLDER_PATTERN = /\{\{[A-Za-z0-9_.-]+\}\}|%\{[A-Za-z0-9_]+\}|\{[A-Za-z0-9_]+\}|:[A-Za-z][A-Za-z0-9_]*/g;
const PLACEHOLDER_SENTINEL = /\uE000(\d+)\uE001/g;

/**
 * Swap every interpolation token for a private-use sentinel before the
 * whole-word regexes run, and put the original bytes back afterwards.
 *
 * `{` counts as a word boundary, so an unmasked run treats `{usuarios}` as the
 * word "usuarios" and rewrites it. The sentinel's private-use characters are
 * not word characters either, which keeps the `\b` anchors around a token
 * exactly where they were.
 */
function maskPlaceholders(value: string): { masked: string; restore: (text: string) => string } {
  const tokens: string[] = [];
  const masked = value.replace(PLACEHOLDER_PATTERN, (token) => {
    tokens.push(token);
    return `\uE000${tokens.length - 1}\uE001`;
  });
  return {
    masked,
    restore: (text: string) => text.replace(PLACEHOLDER_SENTINEL, (_match, index: string) => tokens[Number(index)] ?? _match),
  };
}

/**
 * Apply gender-neutral transformation to a single value
 */
function applyGenderNeutral(value: string, strategy: GenderNeutralStrategy): string {
  const { masked, restore } = maskPlaceholders(value);
  let result = masked;

  // Apply common word replacements (most specific first)
  const patterns = COMMON_GENDERED_WORDS[strategy];
  for (const pattern of patterns) {
    result = result.replace(pattern.from, pattern.to);
  }

  return restore(result);
}

/**
 * Execute the apply-gender-neutral command
 */
export async function executeApplyGenderNeutral(
  options: ApplyGenderNeutralOptions
): Promise<VariantResult> {
  // Validate and read locale file
  const validatedPath = validateFilePath(options.locale);
  const entries = readLocaleFile(validatedPath);

  // Apply gender-neutral transformations
  const transformedEntries: I18nEntry[] = [];
  const changes: string[] = [];

  for (const entry of entries) {
    const originalValue = entry.value;
    const transformedValue = applyGenderNeutral(originalValue, options.strategy);

    if (transformedValue !== originalValue) {
      changes.push(`${entry.key}: "${originalValue}" → "${transformedValue}"`);
    }

    transformedEntries.push({
      key: entry.key,
      value: transformedValue,
    });
  }

  // Write transformed locale back to file
  writeLocaleFile(validatedPath, transformedEntries);

  return {
    adapted: changes.length > 0,
    changes,
  };
}
