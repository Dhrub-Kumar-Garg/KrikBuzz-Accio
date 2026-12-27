import { healthResponseSchema } from '@krikbuzz/shared';

interface ApiStatus {
  reachable: boolean;
  label: string;
}

async function fetchApiHealth(): Promise<ApiStatus> {
  const apiUrl =
    process.env['INTERNAL_API_URL'] ??
    process.env['NEXT_PUBLIC_API_URL'] ??
    'http://localhost:4000';
  try {
    const response = await fetch(`${apiUrl}/api/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      return { reachable: false, label: `API degraded (HTTP ${String(response.status)})` };
    }
    const payload: unknown = await response.json();
    const parsed = healthResponseSchema.safeParse(payload);
    if (!parsed.success) {
      return { reachable: false, label: 'API returned an unexpected health response' };
    }
    return { reachable: true, label: 'API healthy' };
  } catch {
    return { reachable: false, label: 'API offline' };
  }
}

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const apiStatus = await fetchApiHealth();

  return (
    <main className="container">
      <section className="card" aria-labelledby="app-title">
        <p className="eyebrow">Krikbuzz Live</p>
        <h1 id="app-title" className="title">
          Real-time Cricket Match Centre
        </h1>
        <p className="muted" role="status" aria-live="polite">
          Backend status: <strong>{apiStatus.label}</strong>
          {apiStatus.reachable ? ' (PostgreSQL and Redis connected).' : '.'}
        </p>
      </section>
    </main>
  );
}
