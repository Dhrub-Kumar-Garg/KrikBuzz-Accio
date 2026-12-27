/**
 * Resolves the REST API base URL.
 * Defaults to same-origin (`""`) in the browser so NGINX reverse-proxy deployments work seamlessly.
 */
export function getApiBaseUrl(): string {
  const configured = process.env['NEXT_PUBLIC_API_URL']?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, '');
  }
  return '';
}

/**
 * Resolves the WebSocket URL for a match stream (`/ws?matchId=<id>&since=<seq>`).
 */
export function buildMatchWsUrl(matchId: string, since?: number): string {
  const params = new URLSearchParams({ matchId });
  if (since !== undefined) {
    params.set('since', String(since));
  }

  const explicitWs = process.env['NEXT_PUBLIC_WS_URL']?.trim();
  if (explicitWs && explicitWs.length > 0) {
    const normalized = explicitWs.replace(/\/+$/, '');
    const path = normalized.endsWith('/ws') ? normalized : `${normalized}/ws`;
    return `${path}?${params.toString()}`;
  }

  const apiBase = getApiBaseUrl();
  if (apiBase.length > 0) {
    const parsed = new URL(apiBase);
    const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${parsed.host}/ws?${params.toString()}`;
  }

  if (typeof window !== 'undefined') {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws?${params.toString()}`;
  }

  return `ws://localhost:4000/ws?${params.toString()}`;
}
