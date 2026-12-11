# Yoofloe MCP Wrapper (historical)

These instructions apply to the historical wrapper through [0.3.31](https://github.com/yoofloe/yoofloe-obsidian/releases/tag/0.3.31). Current standalone plugin releases do not include it. It lets MCP-capable agents use Yoofloe context and write grounded AI documents into your Obsidian vault.

The connected MCP client or agent calls its own model provider or API. Yoofloe does not provide the model for this wrapper.

## Install

1. Download `yoofloe-obsidian-mcp-wrapper.zip` from the [0.3.31 release](https://github.com/yoofloe/yoofloe-obsidian/releases/tag/0.3.31).
2. Unzip it on the machine where your MCP client runs.
3. Generate a `pat_yfl_...` token in Yoofloe web app Settings.
4. Configure the MCP client with:
   - `command`: `node`
   - `args`: absolute path to the unzipped `mcp-server.js`
   - `YOOFLOE_PAT`: your token
   - `YOOFLOE_VAULT_PATH`: absolute path to your Obsidian vault root
   - `YOOFLOE_SAVE_FOLDER`: optional folder inside the vault, default `Yoofloe`

## Example MCP config

```json
{
  "mcpServers": {
    "yoofloe": {
      "type": "stdio",
      "command": "node",
      "args": ["C:/absolute/path/to/mcp-server.js"],
      "env": {
        "YOOFLOE_PAT": "pat_yfl_...",
        "YOOFLOE_VAULT_PATH": "C:/Users/you/Documents/Obsidian Vault",
        "YOOFLOE_SAVE_FOLDER": "Yoofloe"
      }
    }
  }
}
```

## Safety rules

Connection verification calls GET on `obsidian-data-api` without collecting personal domain records. This requires the matching backend update; HTTP 404/405 reports that diagnostics are unavailable and never triggers a POST fallback.

`yoofloe_mcp_session_status` distinguishes local configuration from server verification. Its `security` field is null until `yoofloe_test_token` succeeds, then contains the checked server contract and verification time. Missing configuration exposes diagnostic tools only. With valid configuration, the existing local note-writing tools remain available; remote Yoofloe Capture is not exposed by this version. A server permission check still applies to every remote request.

- Do not commit real PAT values to `.mcp.json`, shell profiles, prompts, logs, or screenshots.
- `YOOFLOE_VAULT_PATH` must point to your vault root, not the output subfolder.
- The wrapper is personal-only by design and does not include couple/shared exports.
- PAT access and MCP config values cannot decrypt Yoofloe v2 zero-knowledge ciphertext by themselves.
- Existing files are not overwritten; filename collisions use numeric suffixes.
