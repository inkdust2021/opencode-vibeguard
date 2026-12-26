import test from "node:test"
import assert from "node:assert/strict"
import { createDisplayPreprocessor } from "../src/display.js"

const token = "__VG_" + "API_KEY_123456789abc__"
const flush = () => new Promise((resolve) => setImmediate(resolve))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function signal(initial) {
  let value = initial
  return [() => value, (fn) => { value = fn(value) }]
}
function harness(options = {}) {
  const calls = []
  let place = { directory: "/one" }
  let version = 0
  const display = createDisplayPreprocessor({
    signal: (initial) => {
      const [get, set] = signal(initial)
      return [get, (fn) => { set(fn); version++ }]
    },
    location: () => place,
    call: (input, options) => new Promise((resolve, reject) => calls.push({ input, options, resolve, reject })),
    ...options,
  })
  return { ...display, calls, setPlace: (value) => { place = value }, version: () => version }
}

test("display waits for RPC and updates only the exact session, location and text", async () => {
  const h = harness()
  const text = `before ${token}`
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  await flush()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].input, { sessionID: "a", text })
  assert.equal(h.preprocess(`${text} later`, { sessionID: "a" }), undefined)
  assert.equal(h.preprocess(text, { sessionID: "b" }), undefined)
  await flush()
  h.calls[1].resolve("later result")
  await flush()
  h.calls[0].resolve("before restored")
  await flush()
  assert.equal(h.version(), 2)
  assert.equal(h.preprocess(text, { sessionID: "a" }), "before restored")
  assert.equal(h.preprocess(`${text} later`, { sessionID: "a" }), "later result")
  assert.equal(h.preprocess(text, { sessionID: "b" }), undefined)
  h.calls[2].resolve(text)
  await flush()
  assert.equal(h.preprocess(text, { sessionID: "b" }), text)
  h.setPlace({ directory: "/two" })
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  await flush()
  assert.deepEqual(h.calls[3].options.location, { directory: "/two" })
  h.dispose()
})

test("partial placeholders and absent sessions do not call RPC", async () => {
  const h = harness({ streamDelayMs: 5 })
  assert.equal(h.preprocess(token.slice(0, -2), { sessionID: "a", streaming: true }), undefined)
  assert.equal(h.preprocess(token, {}), undefined)
  assert.equal(h.preprocess(token, { sessionID: "" }), undefined)
  await flush()
  assert.equal(h.calls.length, 0)
  h.preprocess(token, { sessionID: "a", streaming: true })
  await sleep(15)
  assert.equal(h.calls.length, 1)
  h.dispose()
})

test("eviction, expiry, failures and disposal reject stale completions", async () => {
  const h = harness({ maxEntries: 1, ttlMs: 20 })
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.preprocess(`${token}!`, { sessionID: "a" })
  await flush()
  assert.equal(h.calls[0].options.signal.aborted, true)
  h.calls[0].resolve("stale")
  await flush()
  assert.equal(h.version(), 0)
  h.calls[1].reject(new Error("do not log"))
  await flush()
  h.preprocess(token, { sessionID: "a" })
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(h.calls[2].options.signal.aborted, true)
  h.calls[2].resolve("expired")
  await flush()
  assert.equal(h.version(), 0)
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.dispose()
  assert.equal(h.calls[3].options.signal.aborted, true)
  h.calls[3].resolve("disposed")
  await flush()
  assert.equal(h.version(), 0)
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
})

test("oversized results are not cached", async () => {
  const h = harness()
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.calls[0].resolve("x".repeat(65537))
  await flush()
  assert.equal(h.version(), 0)
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
  h.dispose()
})

test("workspace locations fail closed, including before scheduled dispatch", async () => {
  const h = harness()
  h.setPlace({ directory: "/one", workspaceID: "workspace" })
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
  await flush()
  assert.equal(h.calls.length, 0)
  h.setPlace({ directory: "/one" })
  h.preprocess(token, { sessionID: "a" })
  h.setPlace({ directory: "/one", workspaceID: "workspace" })
  await flush()
  assert.equal(h.calls.length, 0)
  h.dispose()
})

test("candidate detection rejects bare hashes and supports arbitrary prefixes", async () => {
  const h = harness()
  for (const text of ["123456789abc__", "deadbeef1234__", "abc-123456789abc__", "A_123456789ab__"]) {
    h.preprocess(text, { sessionID: "a" })
  }
  await flush()
  assert.equal(h.calls.length, 0)
  const custom = "!☃" + "API_KEY_123456789abc__"
  h.preprocess(custom, { sessionID: "a" })
  await flush()
  assert.equal(h.calls.length, 1)
  h.dispose()
})

test("streaming updates coalesce, stale calls are aborted, and final text is immediate", async () => {
  const h = harness({ streamDelayMs: 25 })
  const input = { sessionID: "a", messageID: "m", partID: "p", streaming: true }
  for (let i = 0; i < 20; i++) h.preprocess(`${token} ${i}`, input)
  await sleep(10)
  assert.equal(h.calls.length, 0)
  await sleep(30)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].input.text, `${token} 19`)
  h.preprocess(`${token} next`, input)
  assert.equal(h.calls[0].options.signal.aborted, true)
  h.calls[0].resolve("stale")
  h.preprocess(`${token} next`, { ...input, streaming: false })
  await flush()
  assert.equal(h.calls.length, 2)
  h.calls[1].resolve("final")
  await flush()
  assert.equal(h.preprocess(`${token} next`, { ...input, streaming: false }), "final")
  h.dispose()
})

test("RPC failure backs off before retry without logging or a render loop", async () => {
  const h = harness({ retryMs: 20 })
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.calls[0].reject(new Error("synthetic failure"))
  await flush()
  for (let i = 0; i < 20; i++) h.preprocess(token, { sessionID: "a" })
  await flush()
  assert.equal(h.calls.length, 1)
  await sleep(30)
  h.preprocess(token, { sessionID: "a" })
  await flush()
  assert.equal(h.calls.length, 2)
  h.dispose()
})

test("session move invalidates cached and in-flight results only for that session", async () => {
  const h = harness()
  h.preprocess(token, { sessionID: "a" })
  h.preprocess(token, { sessionID: "b" })
  await flush()
  h.calls[0].resolve("value-a")
  h.calls[1].resolve("value-b")
  await flush()
  h.preprocess(`${token}!`, { sessionID: "a" })
  await flush()
  h.invalidateSession("a")
  assert.equal(h.calls[2].options.signal.aborted, true)
  h.calls[2].resolve("stale")
  await flush()
  assert.equal(h.preprocess(token, { sessionID: "b" }), "value-b")
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
  await flush()
  assert.equal(h.calls.length, 4)
  h.dispose()
})

test("dispose before scheduling prevents RPC", async () => {
  const h = harness()
  h.preprocess(token, { sessionID: "a" })
  h.dispose()
  await flush()
  assert.equal(h.calls.length, 0)
})
