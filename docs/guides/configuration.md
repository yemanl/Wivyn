# Configure the development channel

Check the [channel roots](../architecture/storage.md) first. Paths below are relative to the active
`WIVYN_HOME`. Debug normally uses `~/.wivyn-dev`. Keep credentials and personal data outside Git.

## Connect a model gateway

1. Open **⌘, → 模型 → 连接网关**. Choose the detected local Magpie instance or enter the URL,
   protocol and credentials for one compatible gateway.
2. Use **同步模型列表**, select models. **测试连接** probes the draft.
   **保存** writes `config.json` through Core and keeps the previous default if still selected.
   Otherwise the first selected model becomes the default.
3. Use **设为默认** on a saved model to change the default. **同步模型** refreshes the catalog.
4. Optionally choose separate model IDs for conversation titles and introspection. Omitted slots
   follow the default. See [input fields and defaults](../reference/configuration.md).

A key can be reused only at a matching normalized endpoint and protocol. Settings replies omit it.
Use HTTPS for remote endpoints. Plain HTTP is limited to loopback.

Core refreshes the saved gateway's model catalog in the background at startup and when you sync
models in Settings. For an existing model on the same gateway and protocol, provider-reported
capabilities update the saved values. Missing capabilities retain their saved values. Newly
discovered models use model-ID estimates for capabilities the gateway omits.

Model context and output limits have no artificial upper bounds. `maxTokens` must remain below
`contextWindow`. Saved thinking preferences are retained when reasoning remains supported and
resolved against newly advertised thinking levels.

The following synthetic file illustrates the input shape. Replace the example ID and limits with
those of a real model.

### config.json

```json
{
  "gateway": {
    "baseUrl": "http://127.0.0.1:3425/v1",
    "models": [{ "id": "example", "contextWindow": 32768, "maxTokens": 4096 }]
  },
  "defaultModel": "example",
  "slots": { "mind": "example" }
}
```

A saved file takes precedence. On load Core [migrates older multi-provider files](../../apps/core/src/modules/models/configuration.ts)
to **one** gateway and rewrites the file. The enabled default provider is preferred.
Other provider entries are not retained. Back up legacy configuration privately before upgrading.

Without a file, set `WIVYN_MODEL_ENABLED=1`, `WIVYN_MODEL_BASE_URL`, `WIVYN_MODEL_ID` and, for
a remote service, `WIVYN_MODEL_API_KEY`. Optional `WIVYN_MODEL_API` selects the protocol and
`WIVYN_MODEL_IDS` accepts a JSON array. Dev loads `.env` from the working directory unless `WIVYN_ISOLATED_TEST=1`.
Packaged channels and UITest ignore that file.

## Connect tools

- **Skills** live in `skills/<name>/SKILL.md` (channel home) and `~/.agents/skills/<name>/SKILL.md`
  (global fallback). A project's `.agents/skills` and `.wivyn/skills` take precedence for
  project-specific instructions. Use a leading `/<name>` in a message to request a Skill.
- **MCP** settings accept a server-name map or an object containing `mcpServers`. Each entry specifies
  a stdio command (`command`, `args`, `env`, optional `cwd`) or Streamable HTTP URL (`url`, `headers`).
  Values inside `env` and `headers` support `${VAR_NAME}` placeholders resolved strictly in memory at
  connect/reconnect time—raw references stay in `mcp.json` (`0600`) and resolved secrets are never
  written to disk. Missing or empty variables fail closed to `needs_auth` with an `authHint` naming
  only the missing variable names, and recover via `mcp.reconnect` or `connector_status({ refresh: true })`
  once supplied. See the [config parser](../../apps/core/src/modules/mcp/config.ts) and
  [secret resolver](../../apps/core/src/modules/mcp/secrets.ts). Changes through settings
  [reconcile live connections](../architecture/extensions.md). Commands run as the owner.
- **Hooks** can come from `hooks.json`, a project's `.wivyn/hooks.json` or both.
- **LSP** uses built-in language servers and custom entries in `lsp.json`.
  [Extension boundaries](../architecture/extensions.md) explain what each mechanism contributes.
- **Web** settings select a search provider. For SearXNG supply the instance URL.
  This example assumes a local instance. Other providers may require a key.

### web.json

```json
{
  "provider": "searxng",
  "baseUrl": "http://127.0.0.1:8080"
}
```
