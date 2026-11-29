/**
 * Which language is the source text written in?
 *
 * The validator was built for English → Spanish. It scores a value identical
 * to its source 0% ("the model returned the source unchanged"). For a
 * same-language adaptation of Spanish (gender-neutral rewording, a dialect
 * variant) an unchanged key is correct, so the caller must be able to say the
 * source is Spanish. This module infers that from the text when the caller
 * does not state it.
 *
 * Inference is evidence-based and conservative: a text counts as Spanish only
 * when its Spanish evidence outweighs its English evidence. Everything else
 * keeps the default (`en`), including text with no evidence either way, so the
 * EN→ES copy-paste check stays the behaviour a user gets without opting in.
 * Accent-free, function-word-free Spanish falls back to `en`; the
 * `--source-lang es` flag states it explicitly when it matters.
 */
import type { SourceLanguage } from "@dialectos/types";

/**
 * Letters that do not occur in English words: each distinct one is Spanish
 * evidence. Covers á é í ó ú ñ ü and the opening ¿ ¡.
 */
const SPANISH_LETTERS = /[áéíóúñü¿¡]/g;

/**
 * Whole words that are Spanish and are not also ordinary English words. Words
 * shared by both languages (no, a, me, se, todo, ya, si, lo, le, te, bien) are
 * left out on purpose: they are evidence for neither side.
 */
const SPANISH_WORDS = new Set([
  // articles and determiners
  "el", "la", "los", "las", "un", "una", "uno", "unos", "unas", "del", "al",
  // possessives and pronouns
  "su", "sus", "mi", "mis", "tu", "tus", "nuestro", "nuestra", "nuestros", "nuestras",
  "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas", "esto", "eso",
  // conjunctions and prepositions
  "y", "o", "de", "que", "en", "con", "por", "para", "sin", "pero", "ni", "como",
  "más", "muy", "desde", "entre", "hasta", "sobre", "según", "contra", "tras", "hacia",
  "porque", "aunque", "cuando", "donde",
  // copulas and the most common verbs
  "es", "son", "hay", "ser", "fue", "tiene", "tienen", "hace",
  // quantifiers and adverbs
  "siempre", "nunca", "cada", "otro", "otra", "otros", "otras",
  "mismo", "misma", "mismos", "mismas", "toda", "todos", "todas",
]);

/**
 * Whole words that are English and are not also Spanish: function words plus
 * the words a software string is made of. Shared words are left out as above.
 */
const ENGLISH_WORDS = new Set([
  // function words
  "the", "and", "or", "of", "to", "in", "on", "at", "by", "for", "with", "from", "as",
  "into", "about", "after", "before", "over", "under", "between", "through", "during",
  "above", "below", "up", "down", "out", "off", "again", "further", "then", "once",
  "here", "there", "when", "where", "why", "how", "all", "any", "both", "each", "few",
  "more", "most", "other", "some", "such", "only", "own", "same", "so", "than", "too",
  "very", "just", "not", "nor", "now", "also", "if", "because", "while", "which", "who",
  "whom", "this", "that", "these", "those", "an",
  // copulas and auxiliaries
  "is", "are", "was", "were", "be", "been", "being", "do", "does", "did", "will",
  "would", "can", "could", "should", "must", "have", "has", "had",
  // pronouns
  "i", "my", "our", "us", "your", "you", "he", "she", "him", "her", "his", "its", "it",
  "we", "they", "them", "their",
  // the vocabulary of a software string
  "please", "click", "select", "enter", "file", "files", "save", "cancel", "delete",
  "continue", "next", "back", "yes", "welcome", "settings", "account", "download",
  "upload", "close", "open", "new", "edit", "search", "help", "home", "name", "user",
  "version", "list", "item", "page", "button", "message", "try", "retry", "loading",
]);

const SPANISH_WORD_PATTERN = new RegExp(`\\b(?:${[...SPANISH_WORDS].join("|")})\\b`, "giu");
const ENGLISH_WORD_PATTERN = new RegExp(`\\b(?:${[...ENGLISH_WORDS].join("|")})\\b`, "giu");

/** Distinct matches, so one repeated word cannot outvote a whole vocabulary. */
function distinctMatches(text: string, pattern: RegExp): number {
  return new Set(text.toLowerCase().match(pattern) ?? []).size;
}

/**
 * Infer the language of `source`.
 *
 * @returns `es` when the Spanish evidence (distinct Spanish-only letters and
 * words) strictly outweighs the English evidence (distinct English-only
 * words); `en` otherwise, including for empty or evidence-free text.
 */
export function detectSourceLanguage(source: string): SourceLanguage {
  const text = (source ?? "").normalize("NFC");
  const spanish = distinctMatches(text, SPANISH_LETTERS) + distinctMatches(text, SPANISH_WORD_PATTERN);
  if (spanish === 0) return "en";
  return spanish > distinctMatches(text, ENGLISH_WORD_PATTERN) ? "es" : "en";
}

/**
 * Parse a user-supplied `--source-lang` value: `undefined` when the flag was
 * not given (the caller infers the language), otherwise `en` or `es`. Anything
 * else is rejected, so a typo cannot silently pick a mode.
 */
export function parseSourceLanguage(value: string | undefined): SourceLanguage | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "en" || normalized === "es") return normalized;
  throw new Error(
    `Unsupported --source-lang "${value}". Use en (English source, the default) or es (Spanish source, a same-language adaptation).`
  );
}
