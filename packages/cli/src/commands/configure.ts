/**
 * `dialectos configure` — asks once, then writes the config file itself.
 *
 * One line per missing decision, each with a default. The API key is a
 * credential, so asking for it is in-wall: it is read hidden, stored only in
 * the config file (0600 inside a 0700 directory, replaced atomically), and
 * never printed, logged or sent to telemetry.
 */

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import {
  CERTIFIED_MODELS,
  DEFAULT_CUSTOM_API_URL,
  DEFAULT_MODEL,
  LLM_API_FORMATS,
  findCertifiedModel,
  getConfigPath,
  isLocalEndpoint,
  type DialectosConfig,
  type LLMApiFormat,
} from "@dialectos/providers";

export interface ConfigureOptions {
  model?: string;
  apiKeyStdin?: boolean;
  localeDir?: string;
  apiUrl?: string;
  apiFormat?: string;
}

/**
 * The terminal the command talks through. The CLI wires the real one; tests
 * script every part, so the key's path is exercised in-process.
 */
export interface ConfigureIO {
  /** Ask one question; `hidden` reads without echoing (the API key). */
  ask: (question: string, hidden: boolean) => Promise<string>;
  /** Read all of stdin (`--api-key-stdin`). */
  readStdin: () => Promise<string>;
  /** Write one line of the summary; never the key. */
  print: (line: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Whether stdin is a terminal, i.e. whether there is someone to ask. */
  interactive: boolean;
}

export interface ConfigureResult {
  configPath: string;
  config: DialectosConfig;
  /** False when the command replaced an existing file. */
  created: boolean;
}

/** Flags a script passes to get no prompt (an empty `--api-key-stdin` means no key). */
export const NON_INTERACTIVE_FLAGS = ["--model", "--api-key-stdin", "--locale-dir"] as const;

const KEY_QUESTION = "API key? (hidden; stored only in the config file; Enter = none, for a local model)";
const LOCALE_QUESTION = "Locale folder the server may read and write?";

export function modelQuestion(): string {
  const ids = CERTIFIED_MODELS.map((entry) => entry.model).join(" / ");
  return `Model? [${DEFAULT_MODEL}] (${ids} / <any provider model id>)`;
}

export function parseApiFormat(value: string | undefined): LLMApiFormat | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if ((LLM_API_FORMATS as readonly string[]).includes(trimmed)) return trimmed as LLMApiFormat;
  throw new Error(`API format must be one of ${LLM_API_FORMATS.join(", ")}: got "${trimmed}"`);
}

function validateApiUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`API URL must be an http(s) URL: got "${value}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`API URL must be an http(s) URL: got "${value}"`);
  }
  return value;
}

/** The endpoint a custom model gets when the user gives none. */
function defaultCustomApiUrl(apiFormat: LLMApiFormat): string {
  return apiFormat === "lmstudio" ? "http://127.0.0.1:1234" : DEFAULT_CUSTOM_API_URL;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

async function askFormat(io: ConfigureIO): Promise<LLMApiFormat> {
  for (;;) {
    const answer = (await io.ask(`API format? [openai] (${LLM_API_FORMATS.join(" / ")})`, false)).trim();
    if (!answer) return "openai";
    try {
      return parseApiFormat(answer) ?? "openai";
    } catch (error) {
      io.print(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function askApiUrl(io: ConfigureIO, fallback: string): Promise<string> {
  for (;;) {
    const answer = (await io.ask(`API URL? [${fallback}]`, false)).trim();
    if (!answer) return fallback;
    try {
      return validateApiUrl(answer);
    } catch (error) {
      io.print(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Write the file atomically: a 0600 temp file in the target directory, then a
 * rename. The directory is created 0700 when the command has to create it.
 */
export function writeConfigFile(configPath: string, config: DialectosConfig): boolean {
  const existed = existsSync(configPath);
  const dir = dirname(configPath);
  const dirExisted = existsSync(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!dirExisted) chmodSync(dir, 0o700);

  const tmp = join(dir, `.${basename(configPath)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, configPath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return !existed;
}

export async function executeConfigure(options: ConfigureOptions, io: ConfigureIO): Promise<ConfigureResult> {
  const modelFlag = options.model?.trim();
  const localeFlag = options.localeDir?.trim();
  const keyFromStdin = options.apiKeyStdin === true;

  const missing = [
    ...(modelFlag ? [] : ["--model"]),
    ...(keyFromStdin ? [] : ["--api-key-stdin"]),
    ...(localeFlag ? [] : ["--locale-dir"]),
  ];
  if (missing.length > 0 && !io.interactive) {
    throw new Error(
      `dialectos configure is missing ${missing.join(" ")} and stdin is not a terminal, so there is no one to ask. ` +
        "Pass every flag (an empty --api-key-stdin means no key), or run it in a terminal."
    );
  }

  // (a) the model: a certified id fills the API URL and the format from the table
  const model =
    modelFlag || (await io.ask(modelQuestion(), false)).trim() || DEFAULT_MODEL;
  const certified = findCertifiedModel(model);
  let apiFormat = parseApiFormat(options.apiFormat);
  let apiUrl = options.apiUrl?.trim();
  if (!certified) {
    apiFormat ??= await askFormat(io);
    apiUrl ??= await askApiUrl(io, defaultCustomApiUrl(apiFormat));
  }
  apiFormat ??= certified?.apiFormat ?? "openai";
  apiUrl = validateApiUrl(apiUrl || certified?.apiUrl || DEFAULT_CUSTOM_API_URL);

  // (b) the key: a credential, so the product asks instead of a paste into a file
  const apiKey = (
    keyFromStdin ? await io.readStdin() : await io.ask(KEY_QUESTION, true)
  ).trim();

  // (c) the locale folder, in place of a hand-looked-up ALLOWED_LOCALE_DIRS
  const localeAnswer =
    localeFlag || (await io.ask(`${LOCALE_QUESTION} [default: ${io.cwd}]`, false)).trim() || io.cwd;
  const localeDir = resolve(io.cwd, localeAnswer);
  if (!isDirectory(localeDir)) {
    throw new Error(`Locale folder is not a directory: ${localeDir}`);
  }

  // A local endpoint with a non-lmstudio format needs the same allowance as LLM_ALLOW_LOCAL=1;
  // the user chose the address, so the file records that choice.
  const allowLocal = apiFormat !== "lmstudio" && isLocalEndpoint(apiUrl);

  const config: DialectosConfig = {
    model,
    apiUrl,
    apiFormat,
    ...(apiKey ? { apiKey } : {}),
    localeDir,
    ...(allowLocal ? { allowLocal: true } : {}),
  };

  const configPath = getConfigPath(io.env);
  if (!configPath) {
    throw new Error("No home directory for the config file: set DIALECTOS_CONFIG to the path to write.");
  }
  const created = writeConfigFile(configPath, config);

  io.print(`${created ? "Created" : "Updated"} ${configPath}`);
  io.print(`  model:      ${config.model}`);
  io.print(`  api url:    ${config.apiUrl}`);
  io.print(`  api format: ${config.apiFormat}`);
  io.print(`  api key:    ${config.apiKey ? "set (stored in this file only)" : "none"}`);
  io.print(`  locale dir: ${config.localeDir}`);
  if (config.allowLocal) io.print("  local endpoint: allowed");
  io.print('Next: dialectos translate "Hello world" --dialect es-MX');
  return { configPath, config, created };
}

/**
 * The real terminal: prompts are written directly, and the key is read
 * through a muted readline so nothing echoes it.
 */
export function terminalConfigureIO(): ConfigureIO {
  const input = process.stdin;
  const interactive = input.isTTY === true;
  return {
    interactive,
    cwd: process.cwd(),
    env: process.env,
    print: (line) => {
      process.stdout.write(`${line}\n`);
    },
    readStdin: async () => {
      input.setEncoding("utf-8");
      let data = "";
      for await (const chunk of input) data += chunk;
      return data;
    },
    ask: async (question, hidden) => {
      process.stdout.write(`${question} `);
      const output = hidden
        ? new Writable({
            write(_chunk, _encoding, done) {
              done();
            },
          })
        : process.stdout;
      const rl = createInterface({ input, output, terminal: interactive });
      try {
        return await rl.question("");
      } finally {
        rl.close();
      }
    },
  };
}
