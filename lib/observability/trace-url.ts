const TRACE_ID_TOKEN = '{traceId}'

/**
 * Builds a link to one trace in the Phoenix UI from
 * NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE, e.g.
 * `https://phoenix.example/projects/<project>/traces/{traceId}`.
 *
 * Returns null when the template is unset, has no `{traceId}` token, or is
 * not an http(s) URL, so callers can hide the link. The env var is read on
 * every call so tests can change it.
 */
export function buildTraceUrl(traceId: string): string | null {
  const template = process.env.NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE?.trim()
  if (!template || !traceId) return null
  if (!template.includes(TRACE_ID_TOKEN)) return null
  if (!/^https?:\/\//i.test(template)) return null

  return template.replaceAll(TRACE_ID_TOKEN, encodeURIComponent(traceId))
}
