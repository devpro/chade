// matches common secret key names across YAML, JSON, INI, .npmrc, docker config.json and kubeconfig
export const DEFAULT_KEYS = ['token', 'password', 'passwd', 'secret', 'api[_-]?key', 'credential', 'private[_-]?key', '^auth$', 'key-data']

// uses letters as the mask because asterisks act as YAML aliases and Markdown emphasis that store linters reject
export const MASK = 'xxx'

// anchors key matches at word boundaries so long tokens are scanned once instead of from every character
const KEY = /(?<![\w.-])([\w.-]+)(["']?\s*[:=]\s*)/g
// bounds URL scheme length to prevent backtracking across long words
const URL_CREDENTIALS = /([a-z][\w+.-]{0,30}:\/\/)([^\s/@:]+):([^\s/@]+)@/gi
// keeps booleans, numbers and empty values unmasked because they show whether a setting is enabled without leaking secrets
const HARMLESS = /^(true|false|null|yes|no|~|-?\d+)?$/i

export function redact(text: string, extraKeys: string[] = []): { text: string; count: number } {
  const keys = new RegExp([...DEFAULT_KEYS, ...extraKeys].join('|'), 'i')
  let count = 0
  const lines = text.split('\n').map((line) => {
    const redacted = redactLine(line.replace(URL_CREDENTIALS, `$1$2:${MASK}@`), keys)
    if (redacted !== line) count++
    return redacted
  })
  return { text: lines.join('\n'), count }
}

export function redactUrl(url: string): string {
  return url.replace(URL_CREDENTIALS, `$1$2:${MASK}@`)
}

function redactLine(line: string, keys: RegExp): string {
  for (const match of line.matchAll(KEY)) {
    // inspects only the final segment of dotted keys like credential.helper so section names do not mask harmless values
    if (!keys.test(match[1].slice(match[1].lastIndexOf('.') + 1))) continue
    const start = (match.index ?? 0) + match[0].length
    return line.slice(0, start) + redactValue(line.slice(start))
  }
  return line
}

function redactValue(value: string): string {
  // skips nested block openers so inner keys redact their own lines individually
  if (/^[{[|>&*]/.test(value)) return value
  const quote = value[0]
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1)
    if (end < 0) return value
    return HARMLESS.test(value.slice(1, end)) ? value : quote + MASK + value.slice(end)
  }
  // preserves trailing delimiters and spaces such as JSON commas after masking the value
  const trimmed = value.trimEnd()
  const content = trimmed.endsWith(',') ? trimmed.slice(0, -1) : trimmed
  const trailer = value.slice(content.length)
  return HARMLESS.test(content) ? value : MASK + trailer
}
