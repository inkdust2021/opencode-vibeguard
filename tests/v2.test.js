import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin, { VibeGuardPrivacy, PLUGIN_ID, vibeguardSetup, vibeguardV2 } from "../src/index.js"

/**
 * OpenCode V2's plugin loader schema-validates the entrypoint and requires a
 * default export shaped as `{ id, setup | effect }`. A missing `default` fails
 * with `Missing key at ["default"]`; a function `default` fails with
 * `Expected object at ["default"]`. These tests pin that contract so it cannot
 * silently regress (the bug that made 0.1.0 a no-op on V2).
 */
test("V2: default export is an object definition with id + setup", () => {
  assert.equal(typeof plugin, "object")
  assert.ok(plugin, "default export must be present")
  assert.equal(typeof plugin.id, "string")
  assert.ok(plugin.id.length > 0)
  assert.equal(typeof plugin.setup, "function")
  assert.equal(plugin.id, PLUGIN_ID)
  assert.equal(plugin, vibeguardV2)
})

test("V1: named VibeGuardPrivacy export is preserved", () => {
  assert.equal(typeof VibeGuardPrivacy, "function")
})

/** Build a minimal fake of the V2 plugin Context for hook wiring. */
function makeFakeContext(directory) {
  const hooks = {}
  const register = (domain) => async (name, callback) => {
    hooks[`${domain}:${name}`] = callback
    return { dispose: async () => {} }
  }
  return {
    hooks,
    ctx: {
      location: { directory },
      session: { hook: register("session"), location: async () => ({ directory }) },
      tool: { hook: register("tool") },
    },
  }
}

async function withConfig(config, run) {
  const dir = mkdtempSync(join(tmpdir(), "vibeguard-"))
  const file = join(dir, "vibeguard.config.json")
  writeFileSync(file, JSON.stringify(config))
  const prev = process.env.OPENCODE_VIBEGUARD_CONFIG
  process.env.OPENCODE_VIBEGUARD_CONFIG = file
  try {
    return await run(dir)
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_VIBEGUARD_CONFIG
    else process.env.OPENCODE_VIBEGUARD_CONFIG = prev
    rmSync(dir, { recursive: true, force: true })
  }
}

test("V2: setup is a no-op when no config is found", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vibeguard-empty-"))
  const prev = process.env.OPENCODE_VIBEGUARD_CONFIG
  const prevHome = process.env.HOME
  delete process.env.OPENCODE_VIBEGUARD_CONFIG
  // Keep a developer's global VibeGuard config from changing this test's result.
  process.env.HOME = dir
  try {
    const { ctx, hooks } = makeFakeContext(dir)
    const cleanup = await vibeguardSetup(ctx)
    assert.equal(cleanup, undefined)
    assert.deepEqual(Object.keys(hooks), [])
  } finally {
    if (prev !== undefined) process.env.OPENCODE_VIBEGUARD_CONFIG = prev
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test("V2: workspace setup never registers restoration RPC", async () => {
  await withConfig({ enabled: true }, async (dir) => {
    const { ctx, hooks } = makeFakeContext(dir)
    ctx.location.workspaceID = "workspace"
    let registered = false
    ctx.rpc = { register: async () => { registered = true } }
    const cleanup = await vibeguardSetup(ctx)
    assert.equal(registered, false)
    assert.equal(typeof hooks["session:context"], "function")
    await cleanup()
  })
})

test("V2: restore RPC requires a live, trusted, matching base location", async () => {
  await withConfig({ enabled: true, patterns: { keywords: [{ value: "PRIVATE-VALUE", category: "KEY" }] } }, async (dir) => {
    const { ctx, hooks } = makeFakeContext(dir)
    let rpc
    ctx.rpc = { register: async (_definition, handlers) => { rpc = handlers; return { dispose() {} } } }
    const cleanup = await vibeguardSetup(ctx)
    const input = { sessionID: "test", messages: [{ role: "user", content: [{ type: "text", text: "PRIVATE-VALUE" }] }] }
    hooks["session:context"](input)
    const text = input.messages[0].content[0].text
    assert.equal(await rpc.restoreText({ sessionID: "test", text }), "PRIVATE-VALUE")
    const cases = [undefined, async () => undefined, async () => { throw new Error("not found") },
      async () => ({ directory: dir, workspaceID: "wrk_test" }), async () => ({ directory: "/moved" })]
    for (const location of cases) {
      ctx.session.location = location
      assert.equal(await rpc.restoreText({ sessionID: "test", text }), text)
    }
    let complete
    ctx.session.location = () => new Promise((resolve) => { complete = resolve })
    const pending = rpc.restoreText({ sessionID: "test", text })
    await cleanup()
    complete({ directory: dir })
    assert.equal(await pending, text)
  })
})

test("V2: restore RPC bounds repeated large replacements before joining", async () => {
  const secret = "R".repeat(4096)
  await withConfig({ enabled: true, patterns: { keywords: [{ value: secret, category: "LARGE" }] } }, async (dir) => {
    const { ctx, hooks } = makeFakeContext(dir)
    let rpc
    ctx.rpc = { register: async (_definition, handlers) => { rpc = handlers; return { dispose() {} } } }
    const cleanup = await vibeguardSetup(ctx)
    const input = { sessionID: "large", messages: [{ role: "user", content: [{ type: "text", text: secret }] }] }
    hooks["session:context"](input)
    const placeholder = input.messages[0].content[0].text
    assert.notEqual(placeholder, secret)
    const underLimit = Array(15).fill(placeholder).join(" ")
    assert.equal(await rpc.restoreText({ sessionID: "large", text: underLimit }) === Array(15).fill(secret).join(" "), true)
    const oversized = Array(500).fill(placeholder).join(" ")
    assert.equal(await rpc.restoreText({ sessionID: "large", text: oversized }), oversized)
    await cleanup()
  })
})

test("V2: context hook redacts text and tool parts, tool hook restores args", async () => {
  await withConfig(
    {
      enabled: true,
      placeholder_prefix: "__VG_",
      patterns: {
        keywords: [{ value: "SUPERSECRET-123", category: "API_KEY" }],
      },
    },
    async (dir) => {
      const { ctx, hooks } = makeFakeContext(dir)
      let rpc
      let rpcDisposed = false
      ctx.rpc = { register: async (definition, handlers) => {
        assert.deepEqual(Object.keys(definition.methods), ["restoreText"])
        rpc = handlers
        return { dispose: async () => { rpcDisposed = true } }
      } }
      const cleanup = await vibeguardSetup(ctx)
      assert.equal(typeof cleanup, "function")
      for (const name of ["context", "compaction", "generate", "title"]) {
        assert.ok(hooks[`session:${name}`])
        const source = Object.freeze({ type: "text", text: "SUPERSECRET-123" })
        const request = {
          sessionID: "ses_test",
          system: Object.freeze([source]),
          messages: Object.freeze([Object.freeze({ role: "user", content: Object.freeze([source]) })]),
        }
        hooks[`session:${name}`](request)
        assert.doesNotMatch(JSON.stringify(request), /SUPERSECRET-123/)
        assert.equal(source.text, "SUPERSECRET-123")
      }
      assert.ok(hooks["tool:execute.before"])

      class MediaAsset { bytes() { return "example" } }
      const asset = new MediaAsset()
      const media = { type: "media", asset }
      const mediaRequest = { sessionID: "ses_test", messages: [{ role: "user", content: [media] }] }
      hooks["session:context"](mediaRequest)
      assert.equal(mediaRequest.messages[0].content[0].asset, asset)
      assert.equal(asset.bytes(), "example")

      const input = {
        sessionID: "ses_test",
        system: [{ type: "text", text: "system SUPERSECRET-123" }],
        messages: [
          { role: "user", content: [{ type: "text", text: "key=SUPERSECRET-123" }] },
          {
            role: "assistant",
            content: [{ type: "tool-call", id: "t1", name: "bash", input: { command: "echo SUPERSECRET-123" } }],
          },
          {
            role: "tool",
            content: [
              { type: "tool-result", id: "t1", name: "bash", result: { type: "text", value: "SUPERSECRET-123" } },
            ],
          },
        ],
      }

      await hooks["session:context"](input)

      assert.doesNotMatch(input.system[0].text, /SUPERSECRET-123/)
      const redactedText = input.messages[0].content[0].text
      assert.doesNotMatch(redactedText, /SUPERSECRET-123/)
      assert.match(redactedText, /__VG_API_KEY_[a-f0-9]{12}__/)
      assert.equal(await rpc.restoreText({ sessionID: "ses_test", text: redactedText }), "key=SUPERSECRET-123")
      assert.equal(await rpc.restoreText({ sessionID: "other", text: redactedText }), redactedText)
      const unknown = "__VG_" + "API_KEY_000000000000__"
      assert.equal(await rpc.restoreText({ sessionID: "ses_test", text: unknown }), unknown)
      assert.doesNotMatch(JSON.stringify(input.messages[1].content[0].input), /SUPERSECRET-123/)
      assert.doesNotMatch(JSON.stringify(input.messages[2].content[0].result), /SUPERSECRET-123/)

      // The placeholder written into tool args must be restored to the real value.
      const toolInput = { sessionID: "ses_test", input: { command: redactedText } }
      await hooks["tool:execute.before"](toolInput)
      assert.equal(toolInput.input.command, "key=SUPERSECRET-123")

      const frozen = Object.freeze({ nested: Object.freeze([redactedText]) })
      const frozenEvent = { sessionID: "ses_test", input: frozen }
      await hooks["tool:execute.before"](frozenEvent)
      assert.deepEqual(frozenEvent.input, { nested: ["key=SUPERSECRET-123"] })
      assert.equal(frozen.nested[0], redactedText)

      const freeformEvent = { sessionID: "ses_test", input: redactedText }
      await hooks["tool:execute.before"](freeformEvent)
      assert.equal(freeformEvent.input, "key=SUPERSECRET-123")

      await cleanup()
      assert.equal(rpcDisposed, true)
      assert.equal(await rpc.restoreText({ sessionID: "ses_test", text: redactedText }), redactedText)
    },
  )
})
