'use client';

import { useState } from 'react';
import { Badge, Button, EmptyState, OutcomeChip, SectionHeader, Skeleton } from '@/components/ui';
import {
  formatBallLabel,
  formatBallOutcomeAriaLabel,
  formatBallOutcomeChip,
  formatBallSummaryLine,
} from '@/lib/matchFormat';
import type { MatchNote, MatchNoteKind } from '@/lib/matchNotes';
import { resolveEvidenceBalls } from '@/lib/panelHelpers';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

const KIND_LABELS: Readonly<Record<MatchNoteKind, string>> = {
  quick_wickets: 'Wickets',
  fifty: '50',
  hundred: '100',
  big_over: 'Big over',
  partnership_50: 'Partnership',
  innings_result: 'Result',
};

function kindBadgeTone(kind: MatchNoteKind): 'live' | 'danger' | 'neutral' {
  switch (kind) {
    case 'quick_wickets':
      return 'danger';
    case 'fifty':
    case 'hundred':
    case 'big_over':
    case 'innings_result':
      return 'live';
    case 'partnership_50':
      return 'neutral';
  }
}

export interface MatchNotesPanelProps {
  notes: readonly MatchNote[];
  onJumpToBall: (seq: number) => void;
}

export function MatchNotesPanel({ notes, onJumpToBall }: MatchNotesPanelProps) {
  const { balls, tvDelaySeconds, isRewinding, snapshotLoaded, lastError } = useMatch();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const toggleExpanded = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const metaSuffix = isRewinding
    ? ' · Rewind'
    : tvDelaySeconds > 0
      ? ` · Delayed ${String(tvDelaySeconds)}s`
      : '';

  return (
    <section
      aria-label="Match notes"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader
        title="Match Notes"
        meta={`${String(notes.length)} note${notes.length === 1 ? '' : 's'} · Template headlines${metaSuffix}`}
      />
      <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />

      {!snapshotLoaded && balls.length === 0 ? (
        <div
          className="kb-panel"
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          aria-busy="true"
        >
          <span className="sr-only">Loading match notes</span>
          <Skeleton width="35%" height="14px" />
          <Skeleton width="88%" height="18px" />
          <Skeleton width="62%" height="14px" />
        </div>
      ) : notes.length === 0 ? (
        <EmptyState
          title="No match notes yet"
          description="Template headlines appear here for quick wickets, 50s/100s, 15+ run overs, 50-run partnerships, and innings results."
        />
      ) : (
        <ul className="kb-note-list" aria-label="Match note headlines">
          {notes.map((note) => {
            const isExpanded = expandedIds.has(note.id);
            const resolved = isExpanded ? resolveEvidenceBalls(note.ballSeqs, balls) : null;
            const listId = `note-balls-${note.id}`;

            return (
              <li key={note.id} className="kb-note-item">
                <div className="kb-note-head">
                  <Badge tone={kindBadgeTone(note.kind)}>{KIND_LABELS[note.kind]}</Badge>
                  <span className="kb-section-meta">
                    Inn {note.innings} · #{note.seq}
                  </span>
                </div>
                <p className="kb-note-headline">{note.headline}</p>
                <p className="kb-note-detail">{note.detail}</p>

                <div className="kb-note-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onJumpToBall(note.seq);
                    }}
                  >
                    Jump to #{note.seq}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={isExpanded}
                    aria-controls={listId}
                    onClick={() => {
                      toggleExpanded(note.id);
                    }}
                  >
                    {isExpanded
                      ? `Hide balls (${String(note.ballSeqs.length)})`
                      : `Show balls (${String(note.ballSeqs.length)})`}
                  </Button>
                </div>

                {isExpanded && resolved ? (
                  <div id={listId} className="kb-evidence-list">
                    {resolved.matched.map((ball) => (
                      <div key={ball.seq} className="kb-evidence-row">
                        <span className="font-mono" style={{ color: 'var(--ink-secondary)' }}>
                          {formatBallLabel(ball)}
                        </span>
                        <OutcomeChip
                          label={formatBallOutcomeChip(ball)}
                          ariaLabel={formatBallOutcomeAriaLabel(ball)}
                        />
                        <div>
                          <p style={{ color: 'var(--ink)' }}>
                            {ball.commentary ?? formatBallSummaryLine(ball)}
                          </p>
                          <div className="kb-note-ball-meta">
                            <span>
                              {ball.scoreboard.runs}/{ball.scoreboard.wickets}
                            </span>
                            <button
                              type="button"
                              className="kb-note-seq-link"
                              onClick={() => {
                                onJumpToBall(ball.seq);
                              }}
                            >
                              #{ball.seq}
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
