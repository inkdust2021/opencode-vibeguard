import { createSignal } from "solid-js"
import { createDisplayPreprocessor } from "./src/display.js"
import { definition } from "./rpc.js"

export default {
  id: "opencode-vibeguard",
  setup(ctx) {
    // Older/unpatched V2 versions continue to work without display restoration.
    if (!ctx.markdown?.registerPreprocessor) return
    const client = ctx.client.rpc(definition)
    const display = createDisplayPreprocessor({
      call: client.restoreText,
      location: () => ctx.location,
      signal: createSignal,
    })
    const unregister = ctx.markdown.registerPreprocessor(display.preprocess)
    const unsubscribe = ctx.data?.on?.("session.moved", (event) => display.invalidateSession(event.data.sessionID))
    return () => {
      unsubscribe?.()
      unregister()
      display.dispose()
    }
  },
}
