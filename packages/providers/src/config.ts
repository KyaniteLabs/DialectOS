/**
 * DialectOS user configuration — the file `dialectos configure` writes.
 *
 * One loader serves the CLI and the MCP server. Precedence for every provider
 * setting is environment variable > config file > built-in default, so CI and
 * contributors keep working with the env vars alone.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { z } from "zod";
import { jsonErrorOffset, lineColumn } from "./json-error-position.js";

/** Env var naming a config file explicitly (tests, CI, several profiles). */
export const DIALECTOS_CONFIG_ENV = "DIALECTOS_CONFIG";
/** Path under $XDG_CONFIG_HOME (default ~/.config). */
export const DEFAULT_CONFIG_RELPATH = "dialectos/config.json";

export const LLM_API_FORMATS = ["openai", "anthropic", "lmstudio"] as const;
export type LLMApiFormat = (typeof LLM_API_FORMATS)[number];

export interface CertifiedModel {
  readonly model: string;
  readonly apiUrl: string;
  readonly apiFormat: LLMApiFormat;
  readonly note: string;
}

/**
 * Models DialectOS certified. `dialectos configure` fills the endpoint and the
 * format from this table, so a user never looks them up.
 */
export const CERTIFIED_MODELS: readonly CertifiedModel[] = [
  {
    model: "glm-4.5-air",
    apiUrl: "https://api.z.ai/api/anthropic/v1/messages",
    apiFormat: "anthropic",
    note: "recommended default; Z.ai Anthropic-compatible endpoint",
  },
  {
    model: "glm-5.1",
    apiUrl: "https://api.z.ai/api/anthropic/v1/messages",
    apiFormat: "anthropic",
    note: "Z.ai Anthropic-compatible endpoint",
  },
  {
    model: "qwen3.5-9b",
    apiUrl: "http://127.0.0.1:1234",
    apiFormat: "lmstudio",
    note: "local and offline; LM Studio",
  },
];

/** The model `dialectos configure` offers as the default. */
export const DEFAULT_MODEL = "glm-4.5-air";
/** The endpoint a custom model gets when the user gives none: a local OpenAI-compatible server. */
export const DEFAULT_CUSTOM_API_URL = "http://127.0.0.1:1234/v1/chat/completions";

export function findCertifiedModel(model: string): CertifiedModel | undefined {
  return CERTIFIED_MODELS.find((entry) => entry.model === model);
}

const configSchema = z.object({
  model: z.string().min(1),
  apiUrl: z.string().min(1),
  apiFormat: z.enum(LLM_API_FORMATS),
  apiKey: z.string().optional(),
  localeDir: z.string().min(1),
  /** Set by `configure` when the endpoint is a local address; mirrors LLM_ALLOW_LOCAL=1. */
  allowLocal: z.boolean().optional(),
});

/** The config file as stored: model, derived endpoint and format, key, locale folder. */
export type DialectosConfig = z.infer<typeof configSchema>;

/** The home directory the config path derives from; undefined when none can be determined. */
function homeDirectory(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.HOME || env.USERPROFILE;
  if (home) return resolve(home);
  try {
    return homedir() || undefined;
  } catch {
    return undefined;
  }
}

function configDir(env: NodeJS.ProcessEnv): string | undefined {
  if (env.XDG_CONFIG_HOME) return resolve(env.XDG_CONFIG_HOME);
  const home = homeDirectory(env);
  return home ? join(home, ".config") : undefined;
}

/**
 * Where the config file lives: $DIALECTOS_CONFIG, else
 * $XDG_CONFIG_HOME/dialectos/config.json, else ~/.config/dialectos/config.json.
 * Undefined only when no home directory can be determined.
 */
export function getConfigPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[DIALECTOS_CONFIG_ENV]) return resolve(env[DIALECTOS_CONFIG_ENV] as string);
  const dir = configDir(env);
  return dir ? join(dir, DEFAULT_CONFIG_RELPATH) : undefined;
}

/** The path with symlinks resolved when it exists; the resolved path otherwise. */
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** Whether `path` is `dir` itself or lies inside it. */
function holds(dir: string, path: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/**
 * Why `dir` must not be the locale folder, or undefined when it may.
 *
 * The MCP server's file tools may read and write everything under the locale
 * folder. Given the home directory, the filesystem root or a folder that holds
 * the config file, they would reach every dotfile and the API key itself, and
 * the server's own guard against the first two never runs on a configured
 * folder. So `dialectos configure` refuses such a folder and re-asks, and the
 * MCP server refuses a config file that names one, whatever wrote it.
 */
export function unsafeLocaleDirReason(dir: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const target = canonical(dir);
  if (target === parse(target).root) return "the filesystem root";
  const home = homeDirectory(env);
  if (home && target === canonical(home)) return "your home directory";
  const configPath = getConfigPath(env);
  if (configPath && holds(target, canonical(configPath))) {
    return "the folder that holds the config file, and so the API key";
  }
  return undefined;
}

/**
 * Read the config file; undefined when there is none.
 * Throws, naming the path, when a file exists but cannot be read or parsed.
 */
export function readDialectosConfig(env: NodeJS.ProcessEnv = process.env): DialectosConfig | undefined {
  const configPath = getConfigPath(env);
  if (!configPath || !existsSync(configPath)) return undefined;

  const again = " Run `dialectos configure` to write it again.";
  let text: string;
  try {
    text = readFileSync(configPath, "utf-8");
  } catch (error) {
    // The code only: the message of a read error is not ours to quote.
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new Error(`Invalid dialectos config at ${configPath}: cannot be read (${code ?? "read error"}).${again}`);
  }
  // A position of our own, never V8's message: it quotes the text around the
  // error, and the text holds the key.
  const offset = jsonErrorOffset(text);
  if (offset >= 0) {
    const { line, column } = lineColumn(text, offset);
    throw new Error(`Invalid dialectos config at ${configPath}: not valid JSON at line ${line}, column ${column}.${again}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Invalid dialectos config at ${configPath}: not valid JSON.${again}`);
  }

  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    throw new Error(`Invalid dialectos config at ${configPath}: ${where}${issue.message}.${again}`);
  }
  return parsed.data;
}

/**
 * Merge the environment over the config file.
 *
 * `env` omitted: process.env over the file at getConfigPath(). An explicit env
 * object is taken as complete — no file is read — so a caller that builds an
 * env for a test or a subprocess keeps full control. An empty value counts as
 * unset, as the provider factory already treats it.
 */
export function resolveProviderEnv(
  env: NodeJS.ProcessEnv | undefined = undefined,
  config: DialectosConfig | undefined = undefined
): NodeJS.ProcessEnv {
  const source = env ?? process.env;
  const file = config ?? (env === undefined ? readDialectosConfig() : undefined);
  if (!file) return source;

  const merged: NodeJS.ProcessEnv = { ...source };
  // The factory reads LLM_API_URL, then LLM_ENDPOINT, then LM_STUDIO_URL: the
  // file's endpoint applies only when the environment names none of them.
  const envUrl = source.LLM_API_URL || source.LLM_ENDPOINT || source.LM_STUDIO_URL;
  if (!envUrl) merged.LLM_API_URL = file.apiUrl;
  merged.LLM_MODEL = source.LLM_MODEL || file.model;
  merged.LLM_API_FORMAT = source.LLM_API_FORMAT || file.apiFormat;
  merged.LLM_API_KEY = source.LLM_API_KEY || file.apiKey;
  if (!source.LLM_ALLOW_LOCAL && file.allowLocal) merged.LLM_ALLOW_LOCAL = "1";
  return merged;
}

/**
 * Whether an endpoint points at a local or private address, by the same list
 * the LLM provider's endpoint check uses (LLM_ALLOW_LOCAL).
 */
export function isLocalEndpoint(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "0.0.0.0" ||
    hostname.startsWith("127.") ||
    hostname.startsWith("10.") ||
    hostname.startsWith("192.168.") ||
    hostname.startsWith("169.254.") ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    hostname.startsWith("[fc") ||
    hostname.startsWith("[fd")
  );
}
