import Link from 'next/link';
import { healthResponseSchema } from '@krikbuzz/shared';
import { Badge, SectionHeader, StatValue } from '@/components/ui';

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
      return { reachable: false, label: `HTTP ${String(response.status)}` };
    }
    const payload: unknown = await response.json();
    const parsed = healthResponseSchema.safeParse(payload);
    if (!parsed.success) {
      return { reachable: false, label: 'Unexpected response' };
    }
    return { reachable: true, label: 'Healthy' };
  } catch {
    return { reachable: false, label: 'Offline' };
  }
}

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const apiStatus = await fetchApiHealth();

  return (
    <div className="kb-page">
      <header className="kb-masthead">
        <Link href="/" className="kb-brand">
          Krikbuzz Live
        </Link>
        <nav className="kb-nav" aria-label="Primary">
          <Link href="/styleguide">Styleguide</Link>
        </nav>
      </header>

      <main style={{ marginTop: 'var(--space-6)' }} className="sg-stack">
        <section className="sg-group" aria-labelledby="app-title">
          <SectionHeader
            title="Match Centre"
            action={
              <Badge tone={apiStatus.reachable ? 'live' : 'offline'} dot>
                API {apiStatus.label}
              </Badge>
            }
          />
          <h1
            id="app-title"
            style={{ fontSize: '28px', fontWeight: 700, letterSpacing: '-0.02em' }}
          >
            Krikbuzz Live
          </h1>
          <div className="sg-score-figures" role="status" aria-live="polite">
            <StatValue
              label="Backend"
              value={apiStatus.label}
              tone={apiStatus.reachable ? 'green' : 'red'}
            />
            <StatValue label="Match ID" value="demo" />
            <StatValue label="Design System" value="v1.0" />
          </div>
          <p style={{ color: 'var(--ink-secondary)', maxWidth: '64ch' }}>
            Editorial tokens, base UI primitives, typed REST client, auth session validation, and
            single-socket match state are ready. Inspect components on{' '}
            <Link href="/styleguide">/styleguide</Link>.
          </p>
        </section>
      </main>
    </div>
  );
}
