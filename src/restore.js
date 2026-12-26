import { getPlaceholderRegex } from "./session.js"

/**
 * 还原字符串中的占位符；若占位符不在映射表中，则保持原样。
 * @param {string} input
 * @param {{ prefix: string, lookup(ph: string): string | undefined }} session
 */
export function restoreText(input, session) {
  const text = String(input ?? "")
  if (!text) return text
  const re = getPlaceholderRegex(session.prefix)
  return text.replace(re, (ph) => session.lookup(ph) ?? ph)
}

// Avoid constructing an oversized replacement even temporarily. On overflow,
// return the original text rather than a partially restored string.
export function restoreTextBounded(text, session, limit) {
  const chunks = []
  const re = getPlaceholderRegex(session.prefix)
  let end = 0
  let length = 0
  for (const match of text.matchAll(re)) {
    const replacement = session.lookup(match[0]) ?? match[0]
    const nextLength = length + match.index - end + replacement.length
    if (nextLength > limit) return text
    chunks.push(text.slice(end, match.index), replacement)
    length = nextLength
    end = match.index + match[0].length
  }
  if (length + text.length - end > limit) return text
  chunks.push(text.slice(end))
  return chunks.join("")
}

