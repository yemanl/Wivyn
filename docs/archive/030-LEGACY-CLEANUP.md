# Retired file-memory paths for the 0.3.0 upgrade

This is a historical path inventory for the Owner's one-time cleanup, referenced by the [release checklist](../RELEASE-030.md). The implementation agent has not inspected these locations. Paths come from the 0.2.0 memory store and ADR-0020, plus the pre-native paths recorded in STATUS-LOG. They do not assert that a file exists on this Mac.

Quit Stable 0.2.0 and its core before running these commands, and run them before installing/starting 0.3.0. The Owner decided to discard this memory without import or backup. Do not run these commands from an agent task.

```bash
rm -f -- "$HOME/.wivyn/SOUL.md" "$HOME/.wivyn/USER.md" \
  "$HOME/.wivyn/MEMORY.md" "$HOME/.wivyn/VESPER.md"
rm -rf -- "$HOME/.wivyn/memory" "$HOME/.wivyn/projects"
rm -f -- "$HOME/Library/Application Support/Wivyn/modules/memory/index.sqlite" \
  "$HOME/Library/Application Support/Wivyn/modules/memory/index.sqlite-wal" \
  "$HOME/Library/Application Support/Wivyn/modules/memory/index.sqlite-shm"
```

`projects/` held project memory at `~/.wivyn/projects/<basename>-<first-eight-SHA256-of-canonical-cwd>/MEMORY.md`; this is separate from `~/.wivyn/projects.json`, which must be preserved. The active 0.2.0 index path is the Stable data-directory module path above; 0.3.0 rebuilds it for original-message session search.

Earlier builds placed derived indexes in the home. Remove those retired indexes and Vesper state too, if present (the commands are idempotent):

```bash
rm -f -- "$HOME/.wivyn/modules/memory/index.sqlite" \
  "$HOME/.wivyn/modules/memory/index.sqlite-wal" \
  "$HOME/.wivyn/modules/memory/index.sqlite-shm" \
  "$HOME/.wivyn/vines/hiraeth/index.sqlite" \
  "$HOME/.wivyn/vines/hiraeth/index.sqlite-wal" \
  "$HOME/.wivyn/vines/hiraeth/index.sqlite-shm"
rm -rf -- "$HOME/.wivyn/modules/vesper" "$HOME/.wivyn/vines/vesper"
```

Preserve configuration, provider secrets, Skills, MCP/Web settings, `projects.json`, conversation history, file-change records and all four new mind databases. Do not remove the whole home, data directory or `modules/memory` directory. Nightly mind state never returns to Stable. The upgrade starts mind state from blank SQLite truth, not from the retired Markdown files.
