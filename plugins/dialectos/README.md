# DialectOS — Wave 3 vendor-surface package (STAGED, unsubmitted)

STAGED PACKAGING ONLY. Not submitted, not listed, not published.
Wave 3 vendor-surface packaging for in-repo review. CEO-gated per surface.
Voice assets are DO-NOT-COMMIT. Copy pack remains ungated draft.


Version: `0.3.2`

## Surfaces in this tree

- Claude Code: `.claude-plugin/plugin.json` + `.mcp.json`
- ZCode: `.zcode-plugin/plugin.json`
- MiniMax community format: `.minimax-plugin/plugin.json` (no icon.png — MiniMax incomplete)
- Grok catalog payload: `.grok-plugin/entry.json` (UNSUBMITTED)
- OpenCode npm source: `opencode-plugin/` (`private: true`)
- Kimi: `kimi-plugin/README.md`
- DSH: blocked

## MCP launch (stdio, if applicable)

Verify the release tarball SHA-256 against `v0.3.2/SHA256SUMS.txt` before running it (`dialectos-mcp-0.3.2.tgz` = `0f9933a94cadc00b0e92aa4db2b8e1990924124db4bc73842fdde3d4dc88fc2f`):

```sh
curl -fsSLO https://github.com/KyaniteLabs/DialectOS/releases/download/v0.3.2/dialectos-mcp-0.3.2.tgz && echo '0f9933a94cadc00b0e92aa4db2b8e1990924124db4bc73842fdde3d4dc88fc2f  dialectos-mcp-0.3.2.tgz' | sha256sum -c - && pnpm dlx ./dialectos-mcp-0.3.2.tgz
```

The client manifests (`.mcp.json`, `dialectos.mcp.json`, and `opencode-plugin/index.js`) enforce this pinned SHA-256 before running `pnpm dlx` against the verified local archive in `${XDG_CACHE_HOME:-$HOME/.cache}/dialectos/dialectos-mcp-0.3.2.tgz`. Unchecked direct-URL `pnpm dlx` execution is disabled.

## Explicit non-actions

- No marketplace upload, directory submit, npm publish, or MCP registry publish.
- No GPU window. No CS candidate verdict.
- Publishing/listing remains CEO-gated per surface.

## Gaps still blocked

- No marketplace upload.
- `@kyanitelabs/dialectos` npm 404 — smithery.yaml that targets it was NOT added to the product repo.
- MCP registry record is `tech.kyanitelabs/dialectos@0.1.0` with empty packages; repo package is 0.3.2; working MCP artifact is GitHub Release v0.3.2 tarball. These bindings are not yet unified on npm/MCP registry.
- MiniMax missing icon.png.
- Grok SHA unpinned. DSH schema unverified.
- Voice/copy gate BLOCKED; ungated copy pack not used.
