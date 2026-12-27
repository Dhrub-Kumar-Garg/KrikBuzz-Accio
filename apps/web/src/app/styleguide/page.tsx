import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  Badge,
  Button,
  ConnectionIndicator,
  EmptyState,
  ErrorNotice,
  OutcomeChip,
  Rule,
  SectionHeader,
  Skeleton,
  StatValue,
} from '@/components/ui';
import { StyleguideInteractive } from './StyleguideInteractive';

const COLOR_TOKENS = [
  { name: 'Background', hex: '#F5F5F0', value: 'var(--bg)' },
  { name: 'Surface', hex: '#FFFFFF', value: 'var(--surface)' },
  { name: 'Subtle Surface', hex: '#ECECE6', value: 'var(--surface-subtle)' },
  { name: 'Ink', hex: '#171A18', value: 'var(--ink)' },
  { name: 'Secondary Ink', hex: '#525854', value: 'var(--ink-secondary)' },
  { name: 'Border / Rule', hex: '#D8D8D0', value: 'var(--border)' },
  { name: 'Green (Fill)', hex: '#16834A', value: 'var(--green-fill)' },
  { name: 'Green (Small Text)', hex: '#126E3E', value: 'var(--green-text)' },
  { name: 'Red', hex: '#C92A2A', value: 'var(--red)' },
] as const;

const SPACING_STEPS = [4, 8, 12, 16, 20, 24, 32, 40, 48] as const;

export const dynamic = 'force-dynamic';

export default function StyleguidePage() {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }
  return (
    <div className="kb-page">
      <header className="kb-masthead">
        <Link href="/" className="kb-brand">
          Krikbuzz Live
        </Link>
        <nav className="kb-nav" aria-label="Primary">
          <Link href="/">Home</Link>
          <span style={{ color: 'var(--ink)' }}>Styleguide</span>
        </nav>
      </header>

      <main style={{ marginTop: 'var(--space-6)' }} className="sg-stack">
        <section className="sg-group">
          <SectionHeader title="Editorial Design System" meta="4px grid / radius 0-4px / flat" />
          <h1 style={{ fontSize: '28px', fontWeight: 700, letterSpacing: '-0.02em' }}>
            UI Tokens &amp; Base Components
          </h1>
          <p style={{ color: 'var(--ink-secondary)', maxWidth: '68ch' }}>
            Flat surface hierarchy, 1px hairline rules, Inter UI type, and IBM Plex Mono tabular
            figures. No gradients, glass, glow, blobs, emoji icons, or large rounded cards.
          </p>
        </section>

        <section className="sg-group" aria-label="Color tokens">
          <SectionHeader title="Color Tokens" meta="9 tokens" />
          <div className="sg-swatches">
            {COLOR_TOKENS.map((token) => (
              <div key={token.name} className="sg-swatch">
                <div className="sg-swatch-chip" style={{ backgroundColor: token.value }} />
                <div className="sg-swatch-meta">
                  <span className="sg-swatch-name">{token.name}</span>
                  <span className="sg-swatch-hex">{token.hex}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="sg-group" aria-label="Typography">
          <SectionHeader title="Typography" meta="Inter / IBM Plex Mono" />
          <div>
            <div className="sg-type-row">
              <span className="kb-section-meta">Score Display 32/700</span>
              <span className="kb-stat-value kb-stat-value--lg">164/4</span>
            </div>
            <div className="sg-type-row">
              <span className="kb-section-meta">Page Title 28/700</span>
              <span style={{ fontSize: '28px', fontWeight: 700, letterSpacing: '-0.02em' }}>
                Mumbai Mariners vs Bengaluru Bolts
              </span>
            </div>
            <div className="sg-type-row">
              <span className="kb-section-meta">Section Label 12/700</span>
              <span className="kb-section-title">Ball-by-ball commentary</span>
            </div>
            <div className="sg-type-row">
              <span className="kb-section-meta">Body 14/400</span>
              <span>Full length outside off, driven square past backward point for four.</span>
            </div>
            <div className="sg-type-row" style={{ borderBottom: 0 }}>
              <span className="kb-section-meta">Tabular Mono 14/600</span>
              <span className="font-mono" style={{ fontWeight: 600 }}>
                16.4 OV · CRR 9.84 · RRR 8.10 · SEQ 104
              </span>
            </div>
          </div>
        </section>

        <section className="sg-group" aria-label="Spacing scale">
          <SectionHeader title="4px Spacing Scale" meta="4px - 48px" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            {SPACING_STEPS.map((px) => (
              <div
                key={px}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}
              >
                <span
                  className="font-mono"
                  style={{ width: '48px', color: 'var(--ink-secondary)' }}
                >
                  {px}px
                </span>
                <div
                  style={{
                    width: `${String(px * 4)}px`,
                    height: '8px',
                    backgroundColor: 'var(--ink)',
                  }}
                />
              </div>
            ))}
          </div>
        </section>

        <section className="sg-group" aria-label="Score strip specimen">
          <SectionHeader title="Score Strip Specimen" meta="Static layout reference" />
          <div className="sg-score-strip">
            <div>
              <div className="kb-stat-label">Mumbai Mariners · Innings 1</div>
              <div className="kb-stat-value kb-stat-value--lg">
                164/4{' '}
                <span style={{ fontSize: '18px', color: 'var(--ink-secondary)' }}>(16.4)</span>
              </div>
            </div>
            <div className="sg-score-figures">
              <StatValue label="CRR" value="9.84" />
              <StatValue label="Req" value="18 off 20" tone="green" />
              <StatValue label="Last Wkt" value="142/4" tone="red" />
            </div>
          </div>
        </section>

        <section className="sg-group" aria-label="Buttons and status badges">
          <SectionHeader title="Buttons & Status Badges" meta="flat / no glow" />
          <div className="sg-row">
            <Button variant="primary">Primary Action</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="danger">Danger</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="primary" size="sm">
              Small
            </Button>
            <Button variant="secondary" disabled>
              Disabled
            </Button>
            <Button variant="primary" loading>
              Saving...
            </Button>
          </div>
          <Rule />
          <div className="sg-row">
            <ConnectionIndicator state="connecting" />
            <ConnectionIndicator state="live" />
            <ConnectionIndicator state="reconnecting" />
            <ConnectionIndicator state="offline" />
            <Badge tone="solid-green">4 / 6</Badge>
            <Badge tone="solid-red">Wicket</Badge>
            <Badge tone="neutral">Cycle 1</Badge>
          </div>
          <div className="sg-row">
            {['0', '1', '2', '3', '4', '6', 'W', 'WD', 'NB', '1B', '2LB'].map((label) => (
              <OutcomeChip key={label} label={label} />
            ))}
          </div>
        </section>

        <StyleguideInteractive />

        <section className="sg-group" aria-label="Feedback states">
          <SectionHeader title="Feedback States" meta="loading / empty / error" />
          <div
            className="kb-panel"
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          >
            <Skeleton width="35%" height="14px" ariaLabel="Loading header" />
            <Skeleton width="100%" height="20px" />
            <Skeleton width="82%" height="14px" />
          </div>
          <EmptyState
            title="No predictions locked yet"
            description="Predictions for the next unstarted over appear here once submitted."
          />
          <ErrorNotice
            title="Connection interrupted"
            message="Retrying live stream with backoff. Cached scorecard remains readable."
            action={
              <Button variant="secondary" size="sm">
                Retry
              </Button>
            }
          />
        </section>
      </main>
    </div>
  );
}
