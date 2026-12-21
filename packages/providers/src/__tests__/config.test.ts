import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homedir } from "node:os";

import {
  CERTIFIED_MODELS,
  DEFAULT_MODEL,
  findCertifiedModel,
  getConfigPath,
  isLocalEndpoint,
  readDialectosConfig,
  resolveProviderEnv,
  unsafeLocaleDirReason,
} from "../config.js";
import { createProviderRegistry, resetDefaultProviderRegistryForTests } from "../factory.js";
import * as index from "../index.js";

// The real homedir for every test; one test makes it throw.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

const LLM_ENV_KEYS = [
  "LLM_API_URL",
  "LLM_ENDPOINT",
  "LM_STUDIO_URL",
  "LLM_MODEL",
  "LLM_API_FORMAT",
  "LLM_API_KEY",
  "LLM_ALLOW_LOCAL",
  "DEEPL_AUTH_KEY",
];

const ZAI = "https://api.z.ai/api/anthropic/v1/messages";
const GLM_FILE = {
  model: "glm-4.5-air",
  apiUrl: ZAI,
  apiFormat: "anthropic",
  apiKey: "file-key",
  localeDir: "/tmp/locale",
};

let home: string;
let configFile: string;

function writeConfig(value: unknown): string {
  configFile = join(home, "config.json");
  writeFileSync(configFile, typeof value === "string" ? value : JSON.stringify(value));
  return configFile;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dialectos-config-test-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DIALECTOS_CONFIG", "");
  for (const key of LLM_ENV_KEYS) vi.stubEnv(key, "");
  resetDefaultProviderRegistryForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("certified model table", () => {
  it("offers glm-4.5-air as the default and fills its endpoint and format", () => {
    expect(DEFAULT_MODEL).toBe("glm-4.5-air");
    const glm = findCertifiedModel("glm-4.5-air");
    expect(glm?.apiUrl).toBe(ZAI);
    expect(glm?.apiFormat).toBe("anthropic");
    expect(findCertifiedModel("glm-5.1")?.apiFormat).toBe("anthropic");
    expect(findCertifiedModel("qwen3.5-9b")?.apiFormat).toBe("lmstudio");
    expect(findCertifiedModel("no-such-model")).toBeUndefined();
    expect(CERTIFIED_MODELS.map((entry) => entry.model)).toEqual(["glm-4.5-air", "glm-5.1", "qwen3.5-9b"]);
  });

  it("is exported from the package index", () => {
    for (const name of [
      "DIALECTOS_CONFIG_ENV",
      "DEFAULT_CONFIG_RELPATH",
      "LLM_API_FORMATS",
      "CERTIFIED_MODELS",
      "DEFAULT_MODEL",
      "DEFAULT_CUSTOM_API_URL",
      "findCertifiedModel",
      "getConfigPath",
      "readDialectosConfig",
      "resolveProviderEnv",
      "isLocalEndpoint",
    ] as const) {
      expect(index).toHaveProperty(name);
    }
  });
});

describe("getConfigPath", () => {
  it("uses $DIALECTOS_CONFIG when set, resolved against the working directory", () => {
    expect(getConfigPath({ DIALECTOS_CONFIG: "/elsewhere/config.json" })).toBe("/elsewhere/config.json");
    expect(getConfigPath({ DIALECTOS_CONFIG: "rel/config.json" })).toBe(join(process.cwd(), "rel/config.json"));
  });

  it("uses $XDG_CONFIG_HOME/dialectos/config.json, then ~/.config/dialectos/config.json", () => {
    expect(getConfigPath({ XDG_CONFIG_HOME: "/xdg" })).toBe("/xdg/dialectos/config.json");
    expect(getConfigPath({ HOME: "/home/someone" })).toBe("/home/someone/.config/dialectos/config.json");
    expect(getConfigPath({ HOME: home })).toBe(join(home, ".config", "dialectos", "config.json"));
  });

  it("is undefined when no home directory can be determined", () => {
    vi.mocked(homedir).mockImplementationOnce(() => {
      throw new Error("no home directory");
    });
    expect(getConfigPath({})).toBeUndefined();
  });
});

describe("readDialectosConfig", () => {
  it("returns undefined when there is no file", () => {
    expect(readDialectosConfig({ HOME: home })).toBeUndefined();
  });

  it("reads the file $DIALECTOS_CONFIG names", () => {
    const path = writeConfig(GLM_FILE);
    expect(readDialectosConfig({ DIALECTOS_CONFIG: path })).toEqual(GLM_FILE);
  });

  it("reads the file under the XDG path", () => {
    const dir = join(home, ".config", "dialectos");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify(GLM_FILE));
    expect(readDialectosConfig({ HOME: home })).toEqual(GLM_FILE);
  });

  it("keeps allowLocal when the file has it and drops it when the file has not", () => {
    expect(readDialectosConfig({ DIALECTOS_CONFIG: writeConfig({ ...GLM_FILE, allowLocal: true }) })?.allowLocal).toBe(true);
    expect(readDialectosConfig({ DIALECTOS_CONFIG: writeConfig(GLM_FILE) })).not.toHaveProperty("allowLocal");
  });

  it("fails with the path and the way out when the file is not JSON", () => {
    const path = writeConfig("{not json");
    expect(() => readDialectosConfig({ DIALECTOS_CONFIG: path })).toThrow(
      new RegExp(`^Invalid dialectos config at ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .*\\. Run \`dialectos configure\` to write it again\\.$`)
    );
  });

  it("fails naming the first bad field when the file does not match the shape", () => {
    const path = writeConfig({ ...GLM_FILE, apiFormat: "grpc" });
    expect(() => readDialectosConfig({ DIALECTOS_CONFIG: path })).toThrow(/apiFormat: .*Run `dialectos configure`/);
    const noModel = writeConfig({ ...GLM_FILE, model: "" });
    expect(() => readDialectosConfig({ DIALECTOS_CONFIG: noModel })).toThrow(/model: /);
    const array = writeConfig([]);
    expect(() => readDialectosConfig({ DIALECTOS_CONFIG: array })).toThrow(/Invalid dialectos config at .*: /);
  });
});

describe("resolveProviderEnv", () => {
  it("returns the environment as given when there is no file", () => {
    expect(resolveProviderEnv({ A: "1" }, undefined)).toEqual({ A: "1" });
    expect(resolveProviderEnv({ HOME: home })).not.toHaveProperty("LLM_MODEL");
  });

  it("takes every setting from the file when the environment is silent", () => {
    const merged = resolveProviderEnv({ DIALECTOS_CONFIG: configFile }, GLM_FILE);
    expect(merged).toMatchObject({
      LLM_API_URL: ZAI,
      LLM_MODEL: "glm-4.5-air",
      LLM_API_FORMAT: "anthropic",
      LLM_API_KEY: "file-key",
    });
    expect(merged).not.toHaveProperty("LLM_ALLOW_LOCAL");
  });

  it("lets the environment win over the file, setting by setting", () => {
    const merged = resolveProviderEnv(
      {
        LLM_API_URL: "https://env.example/v1/messages",
        LLM_MODEL: "env-model",
        LLM_API_FORMAT: "openai",
        LLM_API_KEY: "env-key",
      },
      GLM_FILE
    );
    expect(merged).toMatchObject({
      LLM_API_URL: "https://env.example/v1/messages",
      LLM_MODEL: "env-model",
      LLM_API_FORMAT: "openai",
      LLM_API_KEY: "env-key",
    });
  });

  it("treats an empty environment value as unset", () => {
    const merged = resolveProviderEnv({ LLM_MODEL: "", LLM_API_KEY: "" }, GLM_FILE);
    expect(merged.LLM_MODEL).toBe("glm-4.5-air");
    expect(merged.LLM_API_KEY).toBe("file-key");
  });

  it("lets LLM_ENDPOINT or LM_STUDIO_URL in the environment stand in for the file's URL", () => {
    expect(resolveProviderEnv({ LLM_ENDPOINT: "https://env.example" }, GLM_FILE).LLM_API_URL).toBeUndefined();
    expect(resolveProviderEnv({ LLM_ENDPOINT: "https://env.example" }, GLM_FILE).LLM_ENDPOINT).toBe("https://env.example");
    expect(resolveProviderEnv({ LM_STUDIO_URL: "http://127.0.0.1:1234" }, GLM_FILE).LLM_API_URL).toBeUndefined();
  });

  it("mirrors the file's allowLocal as LLM_ALLOW_LOCAL=1 unless the environment sets it", () => {
    const local = { ...GLM_FILE, apiUrl: "http://127.0.0.1:1234/v1/chat/completions", apiFormat: "openai" as const, allowLocal: true };
    expect(resolveProviderEnv({}, local).LLM_ALLOW_LOCAL).toBe("1");
    expect(resolveProviderEnv({}, { ...local, allowLocal: false })).not.toHaveProperty("LLM_ALLOW_LOCAL");
    expect(resolveProviderEnv({ LLM_ALLOW_LOCAL: "0" }, local).LLM_ALLOW_LOCAL).toBe("0");
  });

  it("never reads a file for an explicit environment object", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(GLM_FILE));
    expect(resolveProviderEnv({})).not.toHaveProperty("LLM_MODEL");
    expect(resolveProviderEnv({ LLM_MODEL: "only-env" })).toEqual({ LLM_MODEL: "only-env" });
  });

  it("reads the file for the process environment when no object is given", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(GLM_FILE));
    vi.stubEnv("LLM_MODEL", "env-model");
    expect(resolveProviderEnv()).toMatchObject({ LLM_API_URL: ZAI, LLM_MODEL: "env-model", LLM_API_KEY: "file-key" });
  });

  it("carries the other provider variables through", () => {
    const merged = resolveProviderEnv({ DEEPL_AUTH_KEY: "deepl", ENABLE_MYMEMORY: "1" }, GLM_FILE);
    expect(merged).toMatchObject({ DEEPL_AUTH_KEY: "deepl", ENABLE_MYMEMORY: "1", LLM_MODEL: "glm-4.5-air" });
  });
});

describe("createProviderRegistry with the config file", () => {
  it("registers the LLM provider from the file when no env is passed", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(GLM_FILE));
    const registry = createProviderRegistry();
    expect(registry.getAuto().name).toBe("llm");
    expect((registry.get("llm") as unknown as { apiFormat: string }).apiFormat).toBe("anthropic");
  });

  it("registers a certified local model without any LLM_ALLOW_LOCAL", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig({ ...GLM_FILE, model: "qwen3.5-9b", apiUrl: "http://127.0.0.1:1234", apiFormat: "lmstudio" }));
    expect(createProviderRegistry().get("llm")).toBeDefined();
  });

  it("keeps the local-endpoint gate for a custom local model unless the file allowed it", () => {
    const local = { ...GLM_FILE, apiUrl: "http://127.0.0.1:1234/v1/chat/completions", apiFormat: "openai" as const };
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(local));
    expect(() => createProviderRegistry()).toThrow(/localhost\/private addresses unless LLM_ALLOW_LOCAL=1/);
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig({ ...local, allowLocal: true }));
    expect(createProviderRegistry().get("llm")).toBeDefined();
  });

  it("lets an explicit env object ignore the file", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(GLM_FILE));
    expect(createProviderRegistry({}).listProviders()).toEqual([]);
    const registry = createProviderRegistry({ LLM_API_URL: ZAI, LLM_MODEL: "glm-4.5-air" });
    expect((registry.get("llm") as unknown as { apiFormat: string }).apiFormat).toBe("openai");
  });

  it("lets the environment win over the file", () => {
    vi.stubEnv("DIALECTOS_CONFIG", writeConfig(GLM_FILE));
    vi.stubEnv("LLM_API_FORMAT", "openai");
    expect((createProviderRegistry().get("llm") as unknown as { apiFormat: string }).apiFormat).toBe("openai");
  });
});

describe("isLocalEndpoint", () => {
  it("matches the LLM provider's list of local and private addresses", () => {
    for (const url of [
      "http://127.0.0.1:1234/v1/chat/completions",
      "http://localhost:1234",
      "http://app.localhost:8080",
      "http://0.0.0.0/",
      "http://10.1.2.3/",
      "http://192.168.1.1/",
      "http://169.254.1.1/",
      "http://172.16.0.1/",
      "http://[::1]:1234/",
      "http://[fd00::1]/",
    ]) {
      expect(isLocalEndpoint(url), url).toBe(true);
    }
    for (const url of [
      ZAI,
      "http://8.8.8.8/",
      "http://172.32.0.1/",
      "http://example.com/",
      "not a url",
    ]) {
      expect(isLocalEndpoint(url), url).toBe(false);
    }
  });
});

describe("readDialectosConfig: a broken file names its position, never its text", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const configPath = () => {
    const dir = mkdtempSync(join(tmpdir(), "dialectos-broken-"));
    dirs.push(dir);
    return join(dir, "config.json");
  };

  it("reports line and column for an unquoted key value, and no byte of the key", () => {
    const path = configPath();
    const marker = "PROBEBMARKER123456";
    writeFileSync(
      path,
      '{\n  "model": "glm-4.5-air",\n  "apiUrl": "' + ZAI + '",\n  "apiFormat": "anthropic",\n  "apiKey": ' + marker + ",\n" + '  "localeDir": "/tmp"\n}\n'
    );
    let message = "";
    try {
      readDialectosConfig({ DIALECTOS_CONFIG: path });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(
      `Invalid dialectos config at ${path}: not valid JSON at line 5, column 13. Run \`dialectos configure\` to write it again.`
    );
    expect(message).not.toContain(marker);
    expect(message).not.toContain(marker.slice(0, 10));
    expect(message).not.toContain("apiKey");
  });

  it.each([
    ["{broken", "line 1, column 2"],
    ['{"model": "a" "apiUrl": "b"}', "line 1, column 15"],
    ['{"model": "a",}', "line 1, column 15"],
  ])("reports the position for %j", (text, position) => {
    const path = configPath();
    writeFileSync(path, text);
    expect(() => readDialectosConfig({ DIALECTOS_CONFIG: path })).toThrow(
      `Invalid dialectos config at ${path}: not valid JSON at ${position}. Run \`dialectos configure\` to write it again.`
    );
  });

  it("reports a file it cannot read by its error code", () => {
    if (process.getuid?.() === 0) return; // root reads anything; nothing to refuse
    const path = configPath();
    writeFileSync(path, "{}");
    chmodSync(path, 0o000);
    let message = "";
    try {
      readDialectosConfig({ DIALECTOS_CONFIG: path });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^Invalid dialectos config at .*: cannot be read \(EACCES\)\. Run `dialectos configure` to write it again\.$/);
  });
});

describe("unsafeLocaleDirReason", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), "dialectos-home-"));
    dirs.push(dir);
    return dir;
  };

  it("refuses the filesystem root, the home directory and any folder holding the config file", () => {
    const dir = home();
    const project = join(dir, "project");
    mkdirSync(project);
    const env = { HOME: dir };
    // The config file does not exist yet: the rule reads the path, not the file.
    expect(getConfigPath(env)).toBe(join(dir, ".config", "dialectos", "config.json"));

    expect(unsafeLocaleDirReason("/", env)).toBe("the filesystem root");
    expect(unsafeLocaleDirReason(dir, env)).toBe("your home directory");
    expect(unsafeLocaleDirReason(join(project, ".."), env)).toBe("your home directory");
    expect(unsafeLocaleDirReason(join(dir, ".config"), env)).toBe("the folder that holds the config file, and so the API key");
    expect(unsafeLocaleDirReason(join(dir, ".config", "dialectos"), env)).toBe(
      "the folder that holds the config file, and so the API key"
    );
    expect(unsafeLocaleDirReason(project, env)).toBeUndefined();
    expect(unsafeLocaleDirReason(join(project, "locales"), env)).toBeUndefined();
  });

  it("follows DIALECTOS_CONFIG: the folder holding a custom config file is refused too", () => {
    const dir = home();
    const project = join(dir, "project");
    mkdirSync(project);
    const env = { HOME: dir, DIALECTOS_CONFIG: join(project, "dialectos.json") };
    expect(unsafeLocaleDirReason(project, env)).toBe("the folder that holds the config file, and so the API key");
    expect(unsafeLocaleDirReason(dir, env)).toBe("your home directory");
    expect(unsafeLocaleDirReason(join(project, "locales"), env)).toBeUndefined();
  });

  it("sees through a symlink to the home directory", () => {
    const dir = home();
    const link = join(tmpdir(), `dialectos-link-${process.pid}`);
    symlinkSync(dir, link);
    dirs.push(link);
    expect(unsafeLocaleDirReason(link, { HOME: dir })).toBe("your home directory");
  });
});

describe("resolveProviderEnv: LLM_ALLOW_LOCAL", () => {
  it("keeps an explicit LLM_ALLOW_LOCAL=0 against the file's allowLocal: true; empty counts as unset", () => {
    const file = { ...GLM_FILE, allowLocal: true };
    expect(resolveProviderEnv({ LLM_ALLOW_LOCAL: "0" }, file).LLM_ALLOW_LOCAL).toBe("0");
    expect(resolveProviderEnv({ LLM_ALLOW_LOCAL: "" }, file).LLM_ALLOW_LOCAL).toBe("1");
    expect(resolveProviderEnv({}, file).LLM_ALLOW_LOCAL).toBe("1");
    expect(resolveProviderEnv({ LLM_ALLOW_LOCAL: "1" }, file).LLM_ALLOW_LOCAL).toBe("1");
  });
});
