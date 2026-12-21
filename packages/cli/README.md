# @dialectos/cli

CLI commands for Spanish dialect translation workflows.

> v0.3.2 is distributed as GitHub Release tarballs. `GET https://registry.npmjs.org/@kyanitelabs/dialectos` and `GET https://registry.npmjs.org/dialectos` both return 404 — there is no npm package. The tarball bundles the unpublished `@dialectos/*` workspace packages.

## Installation

```bash
# Install the released CLI tarball
pnpm add -g https://github.com/KyaniteLabs/DialectOS/releases/download/v0.3.2/dialectos-cli-0.3.2.tgz

# Or use a local source checkout
pnpm install
pnpm build
```

## Commands

The examples below use the installed `dialectos` binary. For a source checkout, run `pnpm build` first and replace `dialectos` with `node packages/cli/dist/cli.js`.

### Configure (once)

```bash
# One line per decision, each with a default; writes ~/.config/dialectos/config.json (0600) atomically
dialectos configure

# Scripts: all three flags, no prompt (an empty key means none, for a local model)
printf '%s\n' "$ZAI_API_KEY" | dialectos configure --model glm-4.5-air --api-key-stdin --locale-dir .
```

Options: `--model <id>` (a certified id — `glm-4.5-air`, `glm-5.1`, `qwen3.5-9b` — fills in the API URL and format), `--api-key-stdin`, `--locale-dir <dir>` (the folder the MCP server may read and write; default: the current directory, and never `/`, the home directory or the folder holding the config file — those are refused with the reason and asked again), and for any other model `--api-url <url>` and `--api-format <openai|anthropic|lmstudio>`. The CLI and the MCP server read the file; environment variables still win over it (`LLM_API_URL`, `LLM_MODEL`, `LLM_API_FORMAT`, `LLM_API_KEY`, `LLM_ALLOW_LOCAL`, `ALLOWED_LOCALE_DIRS`).

### Translation

```bash
# Translate text to a specific dialect
dialectos translate "Hello world" --dialect es-MX

# Translate with formal / informal register
dialectos translate "Hello world" --dialect es-MX --formal
dialectos translate "Hello world" --dialect es-AR --informal

# Translate a README preserving structure
dialectos translate-readme README.md --dialect es-AR --output README.ar.md

# Translate API documentation
dialectos translate-api-docs api.md --dialect es-CO --output api.co.md
```

### i18n

```bash
# Detect missing keys between locale files
dialectos i18n detect-missing ./locales/en.json ./locales/es.json

# Translate missing keys
dialectos i18n translate-keys ./locales/en.json ./locales/es.json --dialect es-MX

# Batch translate to multiple dialects
dialectos i18n batch-translate ./locales --base en --targets es-MX,es-AR,es-CO

# Create dialect-specific variant from es-ES base
dialectos i18n manage-variants ./locales/es-ES.json --variant es-MX

# Check formality consistency
dialectos i18n check-formality ./locales/es.json --register formal

# Apply gender-neutral language (interpolation tokens such as {usuarios} stay as written)
dialectos i18n apply-gender-neutral ./locales/es.json --strategy latine

# Validate a locale file against its base. A Spanish base is checked as a
# same-language rewrite, so a key identical to its base is valid.
dialectos validate --locale ./locales/es.json --locale-base ./locales/es.base.json --dialect es-MX
```

### Dialects

```bash
# List all supported dialects
dialectos dialects list

# Detect dialect from text
dialectos dialects detect "Che boludo, qué onda?"
dialectos dialects detect "Estimado señor, le saludo cordialmente" --register formal
```

### Glossary

```bash
# Search glossary terms
dialectos glossary search "API"

# Get detailed term info
dialectos glossary get --category programming
```

## Policy Profiles

Choose a preset for safety/reliability tradeoffs:

```bash
# Strict: fail on any error, enforce all validations
dialectos translate-readme README.md --policy strict --dialect es-ES

# Balanced (default): allow partial output, warn on issues
dialectos translate-readme README.md --policy balanced --dialect es-MX

# Permissive: maximize throughput, skip validations
dialectos translate-readme README.md --policy permissive --dialect es-AR
```
