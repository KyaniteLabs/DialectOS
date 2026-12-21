import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  executeConfigure,
  modelQuestion,
  parseApiFormat,
  terminalConfigureIO,
  writeConfigFile,
  type ConfigureIO,
  type ConfigureOptions,
} from "../commands/configure.js";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");
const ZAI = "https://api.z.ai/api/anthropic/v1/messages";
const LOCAL_OPENAI = "http://127.0.0.1:1234/v1/chat/completions";

/** A terminal with scripted answers: every question is recorded, nothing echoes. */
function scriptedTerminal(answers: string[], home: string, cwd: string, interactive = true) {
  const asked: Array<{ question: string; hidden: boolean }> = [];
  const printed: string[] = [];
  let stdin = "";
  const io: ConfigureIO = {
    interactive,
    cwd,
    env: { HOME: home },
    ask: async (question, hidden) => {
      asked.push({ question, hidden });
      return answers.shift() ?? "";
    },
    readStdin: async () => stdin,
    print: (line) => {
      printed.push(line);
    },
  };
  return { io, asked, printed, setStdin: (value: string) => (stdin = value) };
}

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "dialectos-configure-test-"));
  const project = join(home, "project");
  mkdirSync(project);
  return home;
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

/** Every file under `dir` whose content contains `needle`. */
function filesContaining(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (readFileSync(path).includes(needle)) hits.push(path);
    }
  };
  walk(dir);
  return hits;
}

describe("executeConfigure", () => {
  const homes: string[] = [];
  const newHome = () => {
    const home = tempHome();
    homes.push(home);
    return home;
  };
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });

  it("asks once, one line per decision with a default, and writes the expected file into a temp HOME", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal(["", "secret-1", ""], home, cwd);

    const result = await executeConfigure({}, t.io);

    const configPath = join(home, ".config", "dialectos", "config.json");
    expect(result).toMatchObject({ configPath, created: true });
    const stored = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(stored).toEqual({
      model: "glm-4.5-air",
      apiUrl: ZAI,
      apiFormat: "anthropic",
      apiKey: "secret-1",
      localeDir: cwd,
    });
    expect(Object.keys(stored)).toEqual(["model", "apiUrl", "apiFormat", "apiKey", "localeDir"]);
    expect(mode(configPath)).toBe(0o600);
    expect(mode(dirname(configPath))).toBe(0o700);

    expect(t.asked.map((q) => q.hidden)).toEqual([false, true, false]);
    expect(t.asked[0].question).toBe(modelQuestion());
    expect(t.asked[0].question).toMatch(/^Model\? \[glm-4\.5-air\] \(glm-4\.5-air \/ glm-5\.1 \/ qwen3\.5-9b \/ <any provider model id>\)$/);
    expect(t.asked[1].question).toBe(
      "API key? (hidden; stored only in the config file; Enter = none, for a local model)"
    );
    expect(t.asked[2].question).toBe(`Locale folder the server may read and write? [default: ${cwd}]`);

    expect(t.printed[0]).toBe(`Created ${configPath}`);
    expect(t.printed).toContain("  model:      glm-4.5-air");
    expect(t.printed).toContain(`  api url:    ${ZAI}`);
    expect(t.printed).toContain("  api format: anthropic");
    expect(t.printed).toContain("  api key:    set (stored in this file only)");
    expect(t.printed).toContain(`  locale dir: ${cwd}`);
    expect(t.printed.at(-1)).toBe('Next: dialectos translate "Hello world" --dialect es-MX');
    expect(t.printed.join("\n")).not.toContain("secret-1");
  });

  it("a second run updates the file without duplicating", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const first = scriptedTerminal(["", "secret-1", ""], home, cwd);
    const created = await executeConfigure({}, first.io);

    const second = scriptedTerminal([], home, cwd, false);
    second.setStdin("secret-2\n");
    const options: ConfigureOptions = { model: "glm-5.1", apiKeyStdin: true, localeDir: cwd };
    const updated = await executeConfigure(options, second.io);

    expect(updated.configPath).toBe(created.configPath);
    expect(updated.created).toBe(false);
    const stored = JSON.parse(readFileSync(created.configPath, "utf-8"));
    expect(Object.keys(stored)).toEqual(["model", "apiUrl", "apiFormat", "apiKey", "localeDir"]);
    expect(stored).toMatchObject({ model: "glm-5.1", apiKey: "secret-2", localeDir: cwd });
    expect(readdirSync(dirname(created.configPath))).toEqual(["config.json"]);
    expect(mode(created.configPath)).toBe(0o600);
    expect(second.asked).toEqual([]);
    expect(second.printed[0]).toBe(`Updated ${created.configPath}`);
    expect(second.printed.join("\n")).not.toContain("secret-2");
  });

  it("asks nothing when a script passes all three flags", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal([], home, cwd, false);
    t.setStdin("");
    t.io.ask = async () => {
      throw new Error("no prompt expected");
    };

    const result = await executeConfigure({ model: "glm-5.1", apiKeyStdin: true, localeDir: cwd }, t.io);

    const stored = JSON.parse(readFileSync(result.configPath, "utf-8"));
    expect(stored).toMatchObject({ model: "glm-5.1", apiUrl: ZAI, apiFormat: "anthropic", localeDir: cwd });
    expect(stored).not.toHaveProperty("apiKey");
    expect(t.printed).toContain("  api key:    none");
  });

  it("asks a custom model for its format and URL and records the local allowance for a loopback address", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal(["", ""], home, cwd, false);
    t.setStdin("secret-3\n");

    const result = await executeConfigure({ model: "my-model", apiKeyStdin: true, localeDir: cwd }, t.io);

    expect(t.asked.map((q) => [q.question, q.hidden])).toEqual([
      ["API format? [openai] (openai / anthropic / lmstudio)", false],
      [`API URL? [${LOCAL_OPENAI}]`, false],
    ]);
    const stored = JSON.parse(readFileSync(result.configPath, "utf-8"));
    expect(stored).toEqual({
      model: "my-model",
      apiUrl: LOCAL_OPENAI,
      apiFormat: "openai",
      apiKey: "secret-3",
      localeDir: cwd,
      allowLocal: true,
    });
    expect(t.printed).toContain("  local endpoint: allowed");
  });

  it("records no local allowance for a custom model on a public URL", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal(["anthropic", "https://example.com/v1/messages", "", ""], home, cwd);

    const result = await executeConfigure({ model: "claude-dialect" }, t.io);

    const stored = JSON.parse(readFileSync(result.configPath, "utf-8"));
    expect(stored).toMatchObject({ model: "claude-dialect", apiUrl: "https://example.com/v1/messages", apiFormat: "anthropic" });
    expect(stored).not.toHaveProperty("allowLocal");
  });

  it("asks again after an invalid format or URL", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal(["bogus", "openai", "not a url", "https://example.com/v1", "", ""], home, cwd);

    const result = await executeConfigure({ model: "my-model" }, t.io);

    expect(t.asked.map((q) => q.question.split("?")[0])).toEqual([
      "API format", "API format", "API URL", "API URL", "API key", "Locale folder the server may read and write",
    ]);
    expect(t.printed).toContain('  API format must be one of openai, anthropic, lmstudio: got "bogus"');
    expect(t.printed).toContain('  API URL must be an http(s) URL: got "not a url"');
    expect(JSON.parse(readFileSync(result.configPath, "utf-8"))).toMatchObject({ apiFormat: "openai", apiUrl: "https://example.com/v1" });
  });

  it("fails on an invalid flag before anything is written", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal([], home, cwd, false);
    t.setStdin("");
    const base: ConfigureOptions = { apiKeyStdin: true, localeDir: cwd };

    await expect(executeConfigure({ ...base, model: "m", apiFormat: "bogus" }, t.io)).rejects.toThrow(
      /API format must be one of openai, anthropic, lmstudio: got "bogus"/
    );
    await expect(executeConfigure({ ...base, model: "m", apiUrl: "ftp://example.com" }, t.io)).rejects.toThrow(
      /API URL must be an http\(s\) URL/
    );
    expect(existsSync(join(home, ".config"))).toBe(false);
    expect(parseApiFormat("lmstudio")).toBe("lmstudio");
    expect(parseApiFormat(undefined)).toBeUndefined();
    expect(() => parseApiFormat("grpc")).toThrow(/API format must be one of/);
  });

  it("re-asks when a typed locale folder is not a folder, and takes the default after", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    // The model is a flag, so the key is the first question; then the folder, then the re-ask.
    const t = scriptedTerminal(["", "nowhere", ""], home, cwd);

    const result = await executeConfigure({ model: "glm-4.5-air" }, t.io);

    expect(t.printed).toContain(`  Not a folder: ${join(cwd, "nowhere")}. Name a project folder.`);
    expect(t.asked).toHaveLength(3);
    expect(result.config.localeDir).toBe(cwd);
  });

  it("fails before anything is written when --locale-dir is not a folder", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal([], home, cwd, false);
    t.setStdin("a-key\n");

    await expect(
      executeConfigure({ model: "glm-4.5-air", apiKeyStdin: true, localeDir: "nowhere" }, t.io)
    ).rejects.toThrow(`Locale folder is not a directory: ${join(cwd, "nowhere")}`);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });

  describe("the locale folder is never the home directory, the root or the config file's folder", () => {
    it("from the home directory: no default is offered, Enter is refused with the reason, a typed project folder is recorded", async () => {
      const home = newHome();
      const t = scriptedTerminal(["", "", "", "project"], home, home);

      const result = await executeConfigure({}, t.io);

      const question = t.asked[2].question;
      expect(question).toBe(
        "Locale folder the server may read and write? (no default: the current folder is your home directory, which the server's file tools must not be given)"
      );
      expect(question).not.toContain("[default:");
      expect(t.printed).toContain(`  Not ${home}: that is your home directory. Name a project folder.`);
      expect(t.asked).toHaveLength(4);
      expect(result.config.localeDir).toBe(join(home, "project"));
      expect(JSON.parse(readFileSync(result.configPath, "utf-8")).localeDir).toBe(join(home, "project"));
      expect(result.config.localeDir.startsWith(home + sep)).toBe(true);
    });

    it("a typed home directory, root or config folder is refused with the reason and re-asked; the default is then taken", async () => {
      const home = newHome();
      const cwd = join(home, "project");
      for (const [answer, reason] of [
        [home, "your home directory"],
        ["/", "the filesystem root"],
        [join(home, ".config"), "the folder that holds the config file, and so the API key"],
      ] as const) {
        const t = scriptedTerminal(["", "", answer, ""], home, cwd);
        const result = await executeConfigure({}, t.io);
        expect(t.printed).toContain(`  Not ${resolve(cwd, answer)}: that is ${reason}. Name a project folder.`);
        expect(t.asked).toHaveLength(4);
        expect(result.config.localeDir).toBe(cwd);
      }
    });

    it("--locale-dir naming the home directory, the root or the config file's folder fails before the key is read", async () => {
      const home = newHome();
      const cwd = join(home, "project");
      const cases: Array<[string, string]> = [
        [home, "your home directory"],
        ["/", "the filesystem root"],
        [join(home, ".config"), "the folder that holds the config file, and so the API key"],
        [join(home, ".config", "dialectos"), "the folder that holds the config file, and so the API key"],
      ];
      for (const [flag, reason] of cases) {
        const t = scriptedTerminal([], home, cwd, false);
        await expect(
          executeConfigure({ model: "glm-4.5-air", apiKeyStdin: true, localeDir: flag }, t.io)
        ).rejects.toThrow(
          `Locale folder cannot be ${resolve(cwd, flag)}: that is ${reason}, which the server's file tools must not be given. Pass --locale-dir with a project folder.`
        );
        expect(t.asked).toEqual([]);
      }
      expect(existsSync(join(home, ".config"))).toBe(false);
    });

    it("the folder holding a custom DIALECTOS_CONFIG file is refused as well", async () => {
      const home = newHome();
      const project = join(home, "project");
      const t = scriptedTerminal([], home, project, false);
      t.io.env = { HOME: home, DIALECTOS_CONFIG: join(project, "dialectos.json") };
      t.setStdin("a-key\n");

      await expect(
        executeConfigure({ model: "glm-4.5-air", apiKeyStdin: true, localeDir: project }, t.io)
      ).rejects.toThrow(/that is the folder that holds the config file, and so the API key, which the server's file tools must not be given\./);
      expect(existsSync(join(project, "dialectos.json"))).toBe(false);
    });
  });

  it("puts the terminal in raw mode before a hidden prompt is shown and back to cooked mode after; a visible question never does", async () => {
    const calls: string[] = [];
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode(mode: boolean) {
        calls.push(`raw:${mode}`);
        return input;
      },
    }) as unknown as NodeJS.ReadStream;
    const stdout = new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        calls.push(`write:${String(chunk)}`);
        done();
      },
    }) as unknown as NodeJS.WriteStream;
    const io = terminalConfigureIO(input, stdout);
    expect(io.interactive).toBe(true);

    const hidden = io.ask("API key?", true);
    expect(calls[0]).toBe("raw:true");
    expect(calls[1]).toBe("write:API key? ");
    input.write("a-key\r");
    expect(await hidden).toBe("a-key");
    const rawCalls = calls.filter((call) => call.startsWith("raw:"));
    expect(rawCalls[0]).toBe("raw:true");
    expect(rawCalls.at(-1)).toBe("raw:false");
    // Cooked mode never comes back before the question has ended.
    expect(rawCalls.slice(1, -1)).not.toContain("raw:false");

    calls.length = 0;
    const visible = io.ask("Model?", false);
    expect(calls[0]).toBe("write:Model? ");
    input.write("glm-5.1\r");
    expect(await visible).toBe("glm-5.1");
  });

  it("stores no key when the answer is empty", async () => {
    const home = newHome();
    const cwd = join(home, "project");
    const t = scriptedTerminal(["", "", ""], home, cwd);

    const result = await executeConfigure({}, t.io);

    const stored = JSON.parse(readFileSync(result.configPath, "utf-8"));
    expect(Object.keys(stored)).toEqual(["model", "apiUrl", "apiFormat", "localeDir"]);
    expect(t.printed).toContain("  api key:    none");
  });
});

describe("writeConfigFile", () => {
  const dirs: string[] = [];
  const newDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "dialectos-write-test-"));
    dirs.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of dirs) {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replaces an existing file in place, tightens its mode to 0600 and leaves no temp file", () => {
    const dir = newDir();
    const path = join(dir, "config.json");
    writeFileSync(path, '{"model":"old"}', { mode: 0o644 });
    chmodSync(path, 0o644);

    expect(writeConfigFile(path, { model: "new", apiUrl: ZAI, apiFormat: "anthropic", localeDir: "/x" })).toBe(false);

    expect(readFileSync(path, "utf-8")).toBe('{\n  "model": "new",\n  "apiUrl": "https://api.z.ai/api/anthropic/v1/messages",\n  "apiFormat": "anthropic",\n  "localeDir": "/x"\n}\n');
    expect(mode(path)).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  it("creates the directory 0700 and the file 0600, and reports a new file", () => {
    const dir = newDir();
    const path = join(dir, "nested", "dialectos", "config.json");
    expect(writeConfigFile(path, { model: "m", apiUrl: ZAI, apiFormat: "anthropic", localeDir: "/x" })).toBe(true);
    expect(mode(dirname(path))).toBe(0o700);
    expect(mode(path)).toBe(0o600);
  });

  it("leaves no temp file when the write fails", () => {
    const dir = newDir();
    const path = join(dir, "config.json");
    writeFileSync(path, "keep");
    chmodSync(dir, 0o500);

    expect(() => writeConfigFile(path, { model: "m", apiUrl: ZAI, apiFormat: "anthropic", localeDir: "/x" })).toThrow();
    chmodSync(dir, 0o700);

    expect(readFileSync(path, "utf-8")).toBe("keep");
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });
});

describe("the built CLI", () => {
  const KEY = "cli-test-secret-key-9f3a";
  const requests: Array<{ url?: string; authorization?: string; body: { model?: string } }> = [];
  let server: http.Server;
  let url = "";
  const homes: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        requests.push({ url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: "Hola mundo." } }] }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`;
  });

  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });

  function run(args: string[], home: string, extraEnv: Record<string, string> = {}, input = "") {
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(process.execPath, [CLI, ...args], {
        cwd: join(home, "project"),
        env: { HOME: home, PATH: process.env.PATH ?? "", LANG: "C.UTF-8", ...extraEnv },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => done({ status, stdout, stderr }));
      child.stdin.end(input);
    });
  }

  const newHome = () => {
    const home = tempHome();
    homes.push(home);
    return home;
  };

  it("lists configure in its help", async () => {
    const r = await run(["--help"], newHome());
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/configure \[options\]\s+Ask once and write the config file/);
  }, 60_000);

  it("configure writes into a temp HOME and translate uses the file: the key reaches the provider, not the output", async () => {
    const home = newHome();
    const project = join(home, "project");
    const r = await run(
      ["configure", "--model", "mock-model", "--api-url", url, "--api-format", "openai", "--api-key-stdin", "--locale-dir", project],
      home,
      {},
      `${KEY}\n`
    );
    expect(r.status).toBe(0);
    const configPath = join(home, ".config", "dialectos", "config.json");
    expect(JSON.parse(readFileSync(configPath, "utf-8"))).toEqual({
      model: "mock-model",
      apiUrl: url,
      apiFormat: "openai",
      apiKey: KEY,
      localeDir: project,
      allowLocal: true,
    });
    expect(mode(configPath)).toBe(0o600);
    expect(mode(dirname(configPath))).toBe(0o700);
    expect(r.stdout).toContain(`Created ${configPath}`);
    expect(r.stdout).toContain("api key:    set (stored in this file only)");
    expect(r.stdout).not.toContain(KEY);
    expect(r.stderr).not.toContain(KEY);

    const t = await run(["translate", "Hello world", "--dialect", "es-MX"], home);
    expect(t.status).toBe(0);
    expect(t.stdout.trim()).toBe("Hola mundo.");
    expect(requests.at(-1)?.url).toBe("/v1/chat/completions");
    expect(requests.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
    expect(requests.at(-1)?.body.model).toBe("mock-model");
    expect(t.stdout).not.toContain(KEY);
    expect(t.stderr).not.toContain(KEY);

    // Every store the CLI keeps under HOME (translation memory, corpus, telemetry) is scanned.
    const c = await run(["translate", "Hello world", "--dialect", "es-MX", "--corpus"], home);
    expect(c.status).toBe(0);
    expect(c.stdout).not.toContain(KEY);
    expect(c.stderr).not.toContain(KEY);
    expect(filesContaining(home, KEY)).toEqual([configPath]);
  }, 60_000);

  it("lets an environment variable beat the file", async () => {
    const home = newHome();
    const project = join(home, "project");
    const r = await run(
      ["configure", "--model", "mock-model", "--api-url", url, "--api-format", "openai", "--api-key-stdin", "--locale-dir", project],
      home,
      {},
      `${KEY}\n`
    );
    expect(r.status).toBe(0);
    const t = await run(["translate", "Hello world", "--dialect", "es-MX"], home, { LLM_MODEL: "env-model" });
    expect(t.status).toBe(0);
    expect(requests.at(-1)?.body.model).toBe("env-model");
    expect(requests.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
  }, 60_000);

  it("without a terminal, a missing flag exits 1, names it and writes nothing", async () => {
    const home = newHome();
    const r = await run(["configure", "--model", "glm-4.5-air"], home);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/dialectos configure is missing --api-key-stdin --locale-dir and stdin is not a terminal/);
    expect(existsSync(join(home, ".config"))).toBe(false);
  }, 60_000);

  it("refuses a malformed config file by naming it and the way out", async () => {
    const home = newHome();
    mkdirSync(join(home, ".config", "dialectos"), { recursive: true });
    writeFileSync(join(home, ".config", "dialectos", "config.json"), "{broken");
    const r = await run(["translate", "Hello world", "--dialect", "es-MX"], home);
    expect(r.status).toBe(1);
    // The CLI's error sanitizer rewrites file paths to [path]; the line still names the way out.
    expect(r.stderr).toMatch(/Invalid dialectos config at (\[path\]|.*config\.json): .* Run `dialectos configure` to write it again\./);
  }, 60_000);

  it("never prints the key when a hand-edited file has an unquoted key value, and adds no dialect hint", async () => {
    const home = newHome();
    mkdirSync(join(home, ".config", "dialectos"), { recursive: true });
    const marker = "PROBEUNQUOTEDKEY9876";
    writeFileSync(
      join(home, ".config", "dialectos", "config.json"),
      `{\n  "model": "glm-4.5-air",\n  "apiUrl": "${ZAI}",\n  "apiFormat": "anthropic",\n  "apiKey": ${marker},\n  "localeDir": "/tmp"\n}\n`
    );
    const r = await run(["translate", "Hello world", "--dialect", "es-MX"], home);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Invalid dialectos config at .*: not valid JSON at line 5, column 13\. Run `dialectos configure` to write it again\./);
    expect(r.stderr).not.toContain(marker);
    expect(r.stderr).not.toContain(marker.slice(0, 10));
    expect(r.stdout).not.toContain(marker);
    expect(r.stderr).not.toContain("dialects list");
    const leaks = filesContaining(home, marker).filter((path) => path.endsWith("config.json") === false);
    expect(leaks).toEqual([]);
  }, 60_000);
});
