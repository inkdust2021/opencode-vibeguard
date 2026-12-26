English | [中文](README-zh.md)

[![npm](https://img.shields.io/npm/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![downloads](https://img.shields.io/npm/dm/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![license](https://img.shields.io/github/license/inkdust2021/opencode-vibeguard)](LICENSE)
[![node](https://img.shields.io/node/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)

# opencode-vibeguard

Inspired by [VibeGuard](https://github.com/inkdust2021/VibeGuard).

![Screenshot](./screenshot.png)

An OpenCode plugin that:

- Replaces configured sensitive strings with placeholders **before requests are sent to the LLM provider** (the provider never sees plaintext)
- Restores placeholders for local display (V1 also restores completed text in the stored output; experimental V2 restoration is display-only)
- Restores placeholders **before tool execution** (e.g. `bash` / `write` / `edit`) so local tools run with real values

Supports both OpenCode **V1** and **V2** (see [OpenCode V2 support](#opencode-v2-support)).

Note: OpenCode tool calls are stored in the DB with the **real executed args/output**. Before each request, this plugin also redacts **historical tool inputs/outputs** to prevent plaintext from being sent upstream in later turns.

Placeholder format (aligned with VibeGuard):

- Prefix: `__VG_`
- Shape: `__VG_<CATEGORY>_<hash12>__` or `__VG_<CATEGORY>_<hash12>_<N>__`
- `hash12` is the first 12 hex chars of `HMAC-SHA256(session-random secret, original)`, stable within a session and irreversible to the provider

## Install / Use (local dev)

1. Put this plugin directory in your project (e.g. `./opencode-vibeguard/`).
2. Load it in your OpenCode config.

OpenCode V2 resolves a **local directory** through `<dir>/server` (or `<dir>/index`)
and ignores `package.json` `main`/`exports`, so point the config at the directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./opencode-vibeguard"]
}
```

On OpenCode V1 you can reference the entry file directly:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./opencode-vibeguard/src/index.js"]
}
```

3. Put `vibeguard.config.json` in your project root (copy from `vibeguard.config.json.example`).

> Safety note: to avoid unexpected modifications, the plugin becomes a no-op if the config file is missing or `enabled=false`.

## Install / Use (npm)

Reference the package name in `opencode.json` (OpenCode will auto-install it on first use):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-vibeguard"]
}
```

You can also pin a version:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-vibeguard@0.1.0"]
}
```

Optional (manual) install via npm/pnpm/bun (useful for offline / reproducible setups):

```bash
npm i -D opencode-vibeguard
# or: pnpm add -D opencode-vibeguard
# or: bun add -d opencode-vibeguard
```

If you prefer to load from your local `node_modules`, use a `file://` plugin path:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./node_modules/opencode-vibeguard/src/index.js"]
}
```

## OpenCode V2 support

OpenCode V2 (>= 2.0.x) loads plugins through the module's **default export** and
requires it to be an object with an `id` and a `setup` (or `effect`) function.
Older versions of this plugin only exposed a named export, so V2 rejected them
on every startup with:

```
PluginModule.LoadError: Plugin must export a default definition with an id and
an effect or setup function. (cause: SchemaError(Missing key at ["default"]))
```

The entrypoint now exports both:

```js
// V2 (default export — object shape is required; a bare function is rejected too)
export default { id: "opencode-vibeguard", setup }

// V1 (named export)
export const VibeGuardPrivacy = async (ctx) => { ... }
```

The V2 adapter (`src/v2.js`) maps the existing redaction engine onto the V2 hooks:

| Behaviour | V1 hook | V2 hook |
| --- | --- | --- |
| Redact before the model request | `experimental.chat.messages.transform` | `session.hook("context")` |
| Restore before tool execution | `tool.execute.before` | `tool.hook("execute.before")` |

### Experimental V2 display restoration

Rendered assistant Markdown can restore known placeholders asynchronously, without
changing stored messages or model requests. It requires OpenCode 2.0.32 backport
`137a6ad873`, including its synchronous `markdown.registerPreprocessor` and
trusted server-only `ctx.session.location` APIs. Without both, placeholders stay
visible. Source view is not transformed. Partial or unknown placeholders remain
visible until a complete, known token is available. Text over 65,536 characters
is not sent for restoration; results over that limit are not restored. Streaming updates are debounced per message part;
a failed request is eligible for retry after a short cooldown on a later render.

The server verifies the session's current trusted location on every restore RPC.
Missing, unavailable, moved or mismatched sessions fail closed. HTTP RPC in 2.0.32
cannot route to workspace instances, so workspace sessions are intentionally not
restored. The public TUI session location omits workspace identity; a request for
such a session may reach the base instance, which refuses to restore it. Cached
results are invalidated when the TUI receives a session-moved event; until that
event arrives, already-rendered text can remain visible.

The TUI requests restoration of individual text strings for a particular session,
not the mapping table. **This is not a session authorization boundary:** any client
with access to the OpenCode server can call the RPC with any session ID and text.
Server authentication can be optional; even authenticated clients are trusted
server-wide and can request restoration. Do not expose the server to untrusted
clients. RPC requests and responses may contain plaintext secrets; use a trusted,
confidential transport (e.g. localhost or a properly secured encrypted tunnel),
including for remote servers. Proxies and client/server instrumentation must not
log request or response bodies.

Mappings exist only in the server process and expire according to the configured
mapping TTL and capacity; they disappear on reload or restart. The TUI keeps up to
64 recent text results in memory for at most 30 seconds, and clears them on plugin
unload; rendered text may remain on screen after cache expiry. Neither the cache
nor this display restoration persists mappings or restored messages. After a server
restart or expiration, old placeholders cannot be restored unless remapped.

Request redaction covers text and supported tool input/output values, including
primary, compaction, title and session-generate requests. It does not inspect
media attachments or object property names. Do not rely on it to protect secrets
in those locations. Mappings are in memory and disappear when the plugin reloads
or its service restarts.

## Configuration

Config lookup order (first match wins):

1. Path specified by env var `OPENCODE_VIBEGUARD_CONFIG`
2. Project root: `./vibeguard.config.json`
3. Project `.opencode` dir: `./.opencode/vibeguard.config.json`
4. Global dir: `~/.config/opencode/vibeguard.config.json`

See `vibeguard.config.json.example` for an example.

## Tests

```bash
cd opencode-vibeguard
npm test
```

Optional integration check with Bun and a dependency-installed OpenCode backport
checkout (uses temporary config and database fixtures):

```bash
OPENCODE_V2_CHECKOUT=/path/to/backport bun \
  --preload /path/to/backport/packages/tui/node_modules/@opentui/solid/scripts/preload.js \
  tests/runtime-check.mjs
```

## Debug

Enable debug logs (will not print any plaintext secrets; only config path and replace counts):

```bash
OPENCODE_VIBEGUARD_DEBUG=1 opencode .
```

Or set in `vibeguard.config.json`:

```json
{ "debug": true }
```

## Known limitations

- Placeholders can appear during streaming. Restoration requires a complete, known placeholder and, on V2, a successful asynchronous RPC.
