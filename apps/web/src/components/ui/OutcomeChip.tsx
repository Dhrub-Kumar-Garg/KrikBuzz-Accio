export type OutcomeTone = 'dot' | 'run' | 'boundary' | 'wicket' | 'extra';

export interface OutcomeChipProps {
  label: string;
  tone?: OutcomeTone;
  ariaLabel?: string;
}

export function inferOutcomeTone(label: string): OutcomeTone {
  const normalized = label.trim().toUpperCase();
  if (normalized === 'W' || normalized.endsWith('W')) return 'wicket';
  if (normalized === '4' || normalized === '6') return 'boundary';
  if (normalized === '0' || normalized === '•') return 'dot';
  if (
    normalized.includes('WD') ||
    normalized.includes('NB') ||
    normalized.endsWith('LB') ||
    normalized.endsWith('B')
  ) {
    return 'extra';
  }
  return 'run';
}

export function OutcomeChip({ label, tone, ariaLabel }: OutcomeChipProps) {
  const resolvedTone = tone ?? inferOutcomeTone(label);
  const modifier = resolvedTone === 'run' ? '' : `kb-outcome--${resolvedTone}`;

  return (
    <span
      className={['kb-outcome', modifier].filter(Boolean).join(' ')}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
    >
      {label}
    </span>
  );
}
