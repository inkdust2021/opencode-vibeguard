// Portable JSON schemas keep this contract usable by both server and TUI.
export const definition = {
  id: "opencode-vibeguard.display",
  methods: {
    restoreText: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string", minLength: 1, maxLength: 256 }, text: { type: "string", maxLength: 65536 } },
        required: ["sessionID", "text"],
        additionalProperties: false,
      },
      output: { type: "string" },
    },
  },
  events: {},
}
