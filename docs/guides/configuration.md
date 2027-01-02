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

## Personalize identity and instructions

Keep personal prompts outside Git in the active channel home (`WIVYN_HOME`, default `~/.wivyn`).
Core trims each file and truncates above 20,000 characters:

- **`SOUL.md`** (`<home>/SOUL.md`): Optional local identity and voice prompt. When present and
  non-empty, it replaces the neutral built-in `SOUL_BASE_PROMPT` inside the `soul` section while
  retaining learned `self` state (narrative, relationship summary, and held dispositions). When
  absent or empty, Core falls back to the neutral built-in base prompt.
- **`AGENTS.md`** (`<home>/AGENTS.md`): Optional global operating instructions injected across all
  conversations before any project-level `<cwd>/AGENTS.md` or `<cwd>/CLAUDE.md`. Project
  instructions layer after global instructions; when `cwd` resolves to the channel home itself,
  Core deduplicates `<home>/AGENTS.md` so it is injected only once.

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
- **Hooks** merge and hot-reload from `<home>/hooks.json`, a project's `.wivyn/hooks.json`, or both.
  Supported events are `PreToolUse`, `PostToolUse`, `TurnEnd` (`Stop`), and `PreCompact`. Matchers
  accept regex patterns over Wivyn tool names (for example `bash|apply_patch|*`, plus Claude Code
  aliases) and run `command` or `http` hooks with stdin JSON `{event, toolName, args, resultSummary,
  cwd, conversationId}`. `PreToolUse` exit code 2 or `{"decision":"block","reason"}` blocks the call;
  `PostToolUse` `{"additionalContext"}` appends a `[Hook]` note. Core only injects a one-line summary
  into the system prompt when at least one hook is active.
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

## Feishu and Lark

Enable the bot in a self-built app, grant permission to receive direct messages and group mentions,
send and reply as the bot, and upload and download message resources. Subscribe to
`im.message.receive_v1` over a long connection. Add this sibling of `telegram` to `channels.json`
in the channel home. Keep this file private. Replace the placeholders locally and enable the bot.

### channels.json

```json
{
  "feishu": {
    "enabled": false,
    "appId": "cli_example",
    "appSecret": "replace-locally",
    "domain": "feishu",
    "ownerOpenIds": [],
    "ownerChatIds": [],
    "allowedGroupChatIds": [],
    "proactive": false
  }
}
```

Restart Core after editing the file or call `channels.configureFeishu` to apply a patch immediately.
The default domain is `feishu`. Use `lark` for Lark. Changing app ID or domain resets previous bindings.
`channels.feishuStatus` reports connection and pairing state without credentials. These methods are
available to protocol clients. The native settings screen still controls Telegram only.

- Call `channels.startFeishuPairing` and DM `/pair 123456` with the returned single-use code within
  ten minutes. Restarting or reconfiguring invalidates it. Alternatively allow a sender open ID or
  a trusted DM chat ID directly. Only put private chats in `ownerChatIds`. Set `activeConversationId`
  to select an existing owner conversation. DMs support `/status`, `/today` and `/capture <task>`.
- Group access requires the chat ID in `allowedGroupChatIds`, the sender in `ownerOpenIds` and an
  explicit mention of this bot. Each group gets a separate conversation. Replies are public to
  that group and the owner has full tool access. Use only trusted groups.
- Text, rich posts and inline or standalone images go to the model. Use an image-capable model.
  Files up to 10 MiB are stored under the channels data directory. Core removes downloads older
  than a day at startup and before new file downloads.
- Ask for `feishu_send` to send text, an image or a file to owner DMs. Set `proactive` to true
  to include them in off-desktop notifications. The existing `telegram` and `both` delivery
  preferences cover this route, including quiet hours and budgets. Groups receive no proactive pushes.
