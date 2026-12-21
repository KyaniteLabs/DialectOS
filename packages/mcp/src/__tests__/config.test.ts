import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("Configuration System", () => {
  const tempDir = join(tmpdir(), "espanol-mcp-config-test");

  beforeEach(() => {
    // Clear all env vars that might affect config
    delete process.env.ESPANOL_RATE_LIMIT;
    delete process.env.ESPANOL_MAX_FILE_SIZE;
    delete process.env.ESPANOL_MAX_CONTENT_LENGTH;
    delete process.env.ALLOWED_LOCALE_DIRS;
    delete process.env.ESPANOL_LOG_LEVEL;
    delete process.env.DIALECTOS_CONFIG;
    vi.unstubAllEnvs();
    // Keep a developer's own `dialectos configure` file out of these tests.
    vi.stubEnv("HOME", tempDir);
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("should return default config when no args or env", async () => {
    const { loadConfig } = await import("../lib/config.js");
    const config = loadConfig();

    expect(config.rateLimit.maxRequests).toBe(60);
    expect(config.rateLimit.windowMs).toBe(60000);
    expect(config.security.maxFileSize).toBe(512 * 1024);
    expect(config.security.maxContentLength).toBe(50000);
    expect(config.security.allowedDirs).toEqual([]);
    expect(config.logging.level).toBe("error");
  });

  it("should override rate limit from env var", async () => {
    vi.stubEnv("ESPANOL_RATE_LIMIT", "120,30000");
    const { loadConfig } = await import("../lib/config.js");
    const config = loadConfig();

    expect(config.rateLimit.maxRequests).toBe(120);
    expect(config.rateLimit.windowMs).toBe(30000);
  });



  it("should not leak env overrides into later default config loads", async () => {
    const { loadConfig } = await import("../lib/config.js");

    vi.stubEnv("ESPANOL_RATE_LIMIT", "120,30000");
    expect(loadConfig().rateLimit.maxRequests).toBe(120);

    vi.unstubAllEnvs();
    delete process.env.ESPANOL_RATE_LIMIT;

    expect(loadConfig().rateLimit.maxRequests).toBe(60);
    expect(loadConfig().rateLimit.windowMs).toBe(60000);
  });

  it("should fail fast on invalid numeric env vars", async () => {
    vi.stubEnv("ESPANOL_RATE_LIMIT", "many,soon");
    const { loadConfig } = await import("../lib/config.js");

    expect(() => loadConfig()).toThrow(/Invalid MCP config env ESPANOL_RATE_LIMIT/);
  });

  it("should override max file size from env var", async () => {
    vi.stubEnv("ESPANOL_MAX_FILE_SIZE", "1048576");
    const { loadConfig } = await import("../lib/config.js");
    const config = loadConfig();

    expect(config.security.maxFileSize).toBe(1048576);
  });

  it("should override allowed dirs from env var", async () => {
    vi.stubEnv("ALLOWED_LOCALE_DIRS", "/locales,/data");
    const { loadConfig } = await import("../lib/config.js");
    const config = loadConfig();

    expect(config.security.allowedDirs).toEqual(["/locales", "/data"]);
  });

  const CONFIGURE_FILE = {
    model: "glm-4.5-air",
    apiUrl: "https://api.z.ai/api/anthropic/v1/messages",
    apiFormat: "anthropic",
    apiKey: "configure-file-key",
    localeDir: "/from-configure",
  };

  function writeConfigureFile(value: unknown = CONFIGURE_FILE): void {
    mkdirSync(tempDir, { recursive: true });
    const path = join(tempDir, "dialectos-config.json");
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    vi.stubEnv("DIALECTOS_CONFIG", path);
  }

  it("should take the locale folder from the dialectos configure file when neither env nor --config names one", async () => {
    writeConfigureFile();
    const { loadConfig } = await import("../lib/config.js");

    expect(loadConfig().security.allowedDirs).toEqual(["/from-configure"]);
  });

  it("should let ALLOWED_LOCALE_DIRS beat the configure file", async () => {
    writeConfigureFile();
    vi.stubEnv("ALLOWED_LOCALE_DIRS", "/from-env");
    const { loadConfig } = await import("../lib/config.js");

    expect(loadConfig().security.allowedDirs).toEqual(["/from-env"]);
  });

  it("should let the --config file's allowed dirs beat the configure file", async () => {
    writeConfigureFile();
    mkdirSync(tempDir, { recursive: true });
    const mcpConfigPath = join(tempDir, "mcp-config.json");
    writeFileSync(mcpConfigPath, JSON.stringify({ security: { allowedDirs: ["/from-mcp-config"] } }));
    const { loadConfig } = await import("../lib/config.js");

    expect(loadConfig(mcpConfigPath).security.allowedDirs).toEqual(["/from-mcp-config"]);
  });

  it("should fail fast on a malformed configure file", async () => {
    writeConfigureFile("{broken");
    const { loadConfig } = await import("../lib/config.js");

    expect(() => loadConfig()).toThrow(/Invalid dialectos config at .*dialectos-config\.json: .* Run `dialectos configure` to write it again\./);
  });

  it("should take a project folder under the home directory from the configure file", async () => {
    writeConfigureFile({ ...CONFIGURE_FILE, localeDir: join(tempDir, "project") });
    const { loadConfig } = await import("../lib/config.js");

    expect(loadConfig().security.allowedDirs).toEqual([join(tempDir, "project")]);
  });

  it.each([
    [tempDir, "your home directory"],
    ["/", "the filesystem root"],
  ])("should refuse to start on a configure file whose locale folder is %s", async (localeDir, reason) => {
    writeConfigureFile({ ...CONFIGURE_FILE, localeDir });
    const { loadConfig } = await import("../lib/config.js");

    expect(() => loadConfig()).toThrow(
      new RegExp(
        `^Invalid dialectos config at .*dialectos-config\\.json: localeDir is ${reason}, which the server's file tools must not be given\\. Run \`dialectos configure\` from a project folder to write it again\\.$`
      )
    );
    // The server itself: the same refusal before any tool is registered, so no path is ever validated.
    const { createServer } = await import("../index.js");
    expect(() => createServer()).toThrow(/localeDir is .* which the server's file tools must not be given/);
  });

  it("should refuse a configure file whose locale folder merely holds that file, outside the home directory", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "espanol-mcp-config-elsewhere-"));
    try {
      const path = join(elsewhere, "dialectos-config.json");
      writeFileSync(path, JSON.stringify({ ...CONFIGURE_FILE, localeDir: elsewhere }));
      vi.stubEnv("DIALECTOS_CONFIG", path);
      const { loadConfig } = await import("../lib/config.js");

      expect(() => loadConfig()).toThrow(
        /localeDir is the folder that holds the config file, and so the API key, which the server's file tools must not be given/
      );
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("should register the LLM provider from the configure file, with the environment still on top", async () => {
    writeConfigureFile();
    const { createProviderRegistry } = await import("@dialectos/providers");

    const fromFile = createProviderRegistry();
    expect(fromFile.get("llm")).toBeDefined();
    expect((fromFile.get("llm") as unknown as { apiFormat: string }).apiFormat).toBe("anthropic");

    vi.stubEnv("LLM_API_FORMAT", "openai");
    const fromEnv = createProviderRegistry();
    expect((fromEnv.get("llm") as unknown as { apiFormat: string }).apiFormat).toBe("openai");
  });


  it("should fail fast on invalid log level env var", async () => {
    vi.stubEnv("ESPANOL_LOG_LEVEL", "verbose");
    const { loadConfig } = await import("../lib/config.js");

    expect(() => loadConfig()).toThrow(/Invalid MCP config env ESPANOL_LOG_LEVEL/);
  });

  it("should parse config file", async () => {
    mkdirSync(tempDir, { recursive: true });
    const configPath = join(tempDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      rateLimit: { maxRequests: 100, windowMs: 30000 },
      logging: { level: "debug" },
    }));

    const { loadConfig } = await import("../lib/config.js");
    const config = loadConfig(configPath);

    expect(config.rateLimit.maxRequests).toBe(100);
    expect(config.rateLimit.windowMs).toBe(30000);
    expect(config.logging.level).toBe("debug");
  });

  it("should fail fast on invalid config file", async () => {
    mkdirSync(tempDir, { recursive: true });
    const configPath = join(tempDir, "bad.json");
    writeFileSync(configPath, "not valid json{{{");

    const { loadConfig } = await import("../lib/config.js");

    expect(() => loadConfig(configPath)).toThrow(/Invalid MCP config/);
  });

  it("should get config path from CLI args", async () => {
    const { getConfigPath } = await import("../lib/config.js");

    // Mock process.argv
    const originalArgv = process.argv;
    process.argv = ["node", "index.js", "--config", "/etc/espanol.json"];

    const path = getConfigPath();
    expect(path).toBe("/etc/espanol.json");

    process.argv = originalArgv;
  });

  it("should return undefined when no --config arg", async () => {
    const { getConfigPath } = await import("../lib/config.js");

    const originalArgv = process.argv;
    process.argv = ["node", "index.js"];

    const path = getConfigPath();
    expect(path).toBeUndefined();

    process.argv = originalArgv;
  });
});
