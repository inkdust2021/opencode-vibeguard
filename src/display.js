// The cache belongs exclusively to a TUI plugin instance. Nothing here changes
// messages or writes restored text to the conversation store.
export function createDisplayPreprocessor({
  call, location, signal, maxEntries = 64, ttlMs = 30000, streamDelayMs = 120, retryMs = 1000,
}) {
  const entries = new Map()
  const streams = new Map()
  let disposed = false

  function remove(key, entry) {
    if (entries.get(key) !== entry) return
    entries.delete(key)
    if (entry.group && streams.get(entry.group) === key) streams.delete(entry.group)
    entry.result = undefined
    clearTimeout(entry.expiry)
    clearTimeout(entry.delay)
    entry.controller.abort()
  }

  function expireLater(key, entry, delay) {
    clearTimeout(entry.expiry)
    entry.expiry = setTimeout(() => remove(key, entry), delay)
    entry.expiry.unref?.()
  }

  function start(key, entry, input, target) {
    if (entry.started || disposed || entries.get(key) !== entry) return
    clearTimeout(entry.delay)
    entry.started = true
    Promise.resolve().then(() => {
      if (disposed || entries.get(key) !== entry) return undefined
      const current = location()
      if (current?.workspaceID !== undefined || current?.directory !== target?.directory) {
        remove(key, entry)
        return undefined
      }
      return call(input, { location: target, signal: entry.controller.signal })
    }).then((result) => {
      if (disposed || entries.get(key) !== entry) return
      if (typeof result !== "string" || result.length > 65536) {
        expireLater(key, entry, retryMs)
        return
      }
      if (entry.group && streams.get(entry.group) === key) streams.delete(entry.group)
      entry.result = result
      entry.write((value) => value + 1)
    }, () => {
      // Do not log errors (they may contain secrets), or retry on every render.
      if (!disposed && entries.get(key) === entry) expireLater(key, entry, retryMs)
    })
  }

  function preprocess(text, input) {
    // The prefix is configurable, so match the category/hash suffix rather than
    // assuming __VG_. Bare 12-character hex strings are not candidates.
    if (disposed || typeof text !== "string" || text.length > 65536 ||
        typeof input?.sessionID !== "string" || !input.sessionID || input.sessionID.length > 256 ||
        !/[A-Za-z0-9_]_[a-f0-9]{12}(?:_\d+)?__/i.test(text)) return
    const current = location()
    // 2.0.32's RPC route cannot select workspaceID. Do not fall back to base.
    if (current?.workspaceID !== undefined) return
    const target = current ? { directory: current.directory } : undefined
    const key = JSON.stringify([target ?? null, input.sessionID, text])
    const cached = entries.get(key)
    if (cached) {
      entries.delete(key)
      entries.set(key, cached)
      if (!input.streaming && !cached.started) start(key, cached, { sessionID: input.sessionID, text }, target)
      cached.read()
      return cached.result
    }

    // Coalesce streaming updates for the same part; if identifiers are absent,
    // conservatively coalesce within the session. A completed part bypasses the delay.
    const group = input.streaming ? JSON.stringify([target ?? null, input.sessionID, input.messageID ?? null, input.partID ?? null]) : undefined
    if (group) {
      const previousKey = streams.get(group)
      const previous = entries.get(previousKey)
      if (previous && previous.result === undefined) remove(previousKey, previous)
    }
    while (entries.size >= maxEntries) {
      const [oldKey, old] = entries.entries().next().value
      remove(oldKey, old)
    }
    // Per-entry signals prevent unrelated messages from thrashing the cache.
    const [read, write] = signal(0)
    const entry = { controller: new AbortController(), read, write, result: undefined, group, started: false, sessionID: input.sessionID }
    entries.set(key, entry)
    if (group) streams.set(group, key)
    expireLater(key, entry, ttlMs)
    const request = { sessionID: input.sessionID, text }
    if (group) {
      entry.delay = setTimeout(() => start(key, entry, request, target), streamDelayMs)
      entry.delay.unref?.()
    } else {
      start(key, entry, request, target)
    }
    entry.read()
    return entry.result
  }

  return {
    preprocess,
    invalidateSession(sessionID) {
      if (disposed || !sessionID) return
      const matches = [...entries].filter(([, entry]) => entry.sessionID === sessionID)
      for (const [key, entry] of matches) remove(key, entry)
      // Notify after removing all old entries so rerenders cannot reuse them.
      for (const [, entry] of matches) entry.write((value) => value + 1)
    },
    dispose() {
      disposed = true
      for (const [key, entry] of entries) remove(key, entry)
    },
  }
}
