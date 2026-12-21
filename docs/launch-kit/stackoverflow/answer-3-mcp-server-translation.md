> Status: draft, not approved for publication. Do not publish until `docs/plans/2026-05-10-launch-remediation-plan.md` final launch gates pass.
>
# Stack Overflow Answer: MCP server for translation

**Question to search for:** "mcp server translation" or "model context protocol translate tool"

**Tags to target:** `mcp`, `model-context-protocol`, `translation`, `ai`, `claude`

---

If you're using Claude Desktop, Cursor, or any MCP client and want **native translation tools**, you need an MCP server that exposes translation capabilities.

**[DialectOS](https://github.com/KyaniteLabs/DialectOS)** is an MCP server built specifically for Spanish dialect translation. It exposes 18 tools:

Install the CLI and answer three questions once (one line per decision, each with a default; `glm-4.5-air` through Z.ai is the default model, a local LM Studio model is another choice). DialectOS writes its own config file, so no key goes into the client's config:

```bash
pnpm add -g https://github.com/KyaniteLabs/DialectOS/releases/download/v0.3.2/dialectos-cli-0.3.2.tgz
dialectos configure
```

The client entry is then command and args only; the server reads that file for the model, the key and the folder it may use:

```json
{
  "mcpServers": {
    "dialectos": {
      "command": "pnpm",
      "args": [
        "dlx",
        "https://github.com/KyaniteLabs/DialectOS/releases/download/v0.3.2/dialectos-mcp-0.3.2.tgz"
      ]
    }
  }
}
```

**Available tools:**
- `translate_text` — translate with dialect-aware prompts
- `translate_markdown` — preserve tables, code blocks, links
- `detect_dialect` — identify which Spanish dialect a text uses
- `detect_missing_keys` — compare locale files
- `check_formality` — verify tú vs usted consistency
- `search_glossary` — look up regional terms
- `list_dialects` — see all 25 supported variants

**Why this matters:** Instead of copy-pasting into ChatGPT and hoping it knows Puerto Rican Spanish, you get **deterministic, tested, dialect-aware translation** with quality gates.

open-source, automated tests, works with any OpenAI/Anthropic/local LLM.
