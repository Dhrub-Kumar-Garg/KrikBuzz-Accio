'use client';

import { useState, type SyntheticEvent } from 'react';
import {
  Button,
  EmptyState,
  OutcomeChip,
  SectionHeader,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import {
  formatBallLabel,
  formatBallOutcomeAriaLabel,
  formatBallOutcomeChip,
  formatBallSummaryLine,
} from '@/lib/matchFormat';
import { ASK_SUGGESTED_QUESTIONS, resolveEvidenceBalls } from '@/lib/panelHelpers';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

interface AskHistoryItem {
  id: string;
  question: string;
  answer: string;
  evidence: number[];
  askedAt: string;
}

const MAX_HISTORY = 20;

export function AskPanel() {
  const { match, balls, snapshotLoaded, lastError, seedBalls } = useMatch();
  const { user, token, api, openAuthDialog } = useAuth();
  const [question, setQuestion] = useState('');
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [history, setHistory] = useState<AskHistoryItem[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  const submitQuestion = async (rawQuestion: string): Promise<void> => {
    if (!match) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    const trimmed = rawQuestion.trim();
    if (trimmed.length === 0) return;

    setAsking(true);
    setError(null);
    setLastFailedQuestion(null);
    try {
      const res = await api.askMatch(match.id, { question: trimmed }, { token });
      const entry: AskHistoryItem = {
        id: `${String(Date.now())}-${String(Math.random()).slice(2, 8)}`,
        question: trimmed,
        answer: res.answer,
        evidence: res.evidence,
        askedAt: new Date().toISOString(),
      };
      setHistory((prev) => [entry, ...prev].slice(0, MAX_HISTORY));
      setQuestion('');
    } catch (err: unknown) {
      setLastFailedQuestion(trimmed);
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to answer right now.');
      }
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitQuestion(question);
  };

  const toggleEvidence = async (item: AskHistoryItem): Promise<void> => {
    const nextOpen = !expandedIds.has(item.id);
    setExpandedIds((prev) => {
      const copy = new Set(prev);
      if (nextOpen) {
        copy.add(item.id);
      } else {
        copy.delete(item.id);
      }
      return copy;
    });

    if (nextOpen && match && item.evidence.length > 0) {
      const { missingSeqs } = resolveEvidenceBalls(item.evidence, balls);
      if (missingSeqs.length > 0) {
        const minMissing = Math.min(...missingSeqs);
        try {
          const fetched = await api.getBallsSince(match.id, Math.max(0, minMissing - 1));
          seedBalls(fetched.balls);
        } catch {
          // Display whichever evidence seqs are already available.
        }
      }
    }
  };

  return (
    <section
      aria-label="Ask the match"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader title="Ask the Match" meta="Grounded stats only" />
      <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />

      {!snapshotLoaded ? (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          aria-busy="true"
        >
          <span className="sr-only">Loading ask panel</span>
          <Skeleton width="60%" height="14px" />
          <Skeleton width="100%" height="56px" />
        </div>
      ) : null}

      <div className="kb-chip-row" role="group" aria-label="Suggested questions">
        {ASK_SUGGESTED_QUESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            className="kb-chip-btn"
            disabled={asking}
            onClick={() => {
              setQuestion(suggestion);
              if (user && token) {
                void submitQuestion(suggestion);
              } else {
                openAuthDialog('login');
              }
            }}
          >
            {suggestion}
          </button>
        ))}
      </div>

      <form
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
      >
        <Textarea
          id="kb-ask-input"
          label="Question"
          placeholder="Who is the top scorer?"
          maxLength={500}
          value={question}
          disabled={!user || asking}
          onChange={(event) => {
            setQuestion(event.target.value);
          }}
          hint="Computed strictly from stored deliveries. Limit 10/min."
        />
        {error ? (
          <div
            className="kb-chat-inline-err"
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
            }}
          >
            <span>{error}</span>
            {lastFailedQuestion ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  void submitQuestion(lastFailedQuestion);
                }}
              >
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}
        {user ? (
          <Button type="submit" variant="primary" size="sm" loading={asking}>
            Ask
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              openAuthDialog('login');
            }}
          >
            Sign in to ask
          </Button>
        )}
      </form>

      {history.length === 0 ? (
        <EmptyState
          title="No questions asked yet"
          description="Pick a suggested question or type one to inspect grounded match stats."
        />
      ) : (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          role="region"
          aria-label="Question history"
        >
          {history.map((item) => {
            const expanded = expandedIds.has(item.id);
            const resolved = expanded ? resolveEvidenceBalls(item.evidence, balls) : null;
            return (
              <article key={item.id} className="kb-panel">
                <p style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ink-secondary)' }}>
                  {item.question}
                </p>
                <p style={{ fontSize: '13px', color: 'var(--ink)', marginTop: '4px' }}>
                  {item.answer}
                </p>

                {item.evidence.length > 0 ? (
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-expanded={expanded}
                      aria-controls={`evidence-${item.id}`}
                      onClick={() => {
                        void toggleEvidence(item);
                      }}
                    >
                      {expanded
                        ? `Hide the balls (${String(item.evidence.length)})`
                        : `Show the balls (${String(item.evidence.length)})`}
                    </Button>

                    {expanded && resolved ? (
                      <div id={`evidence-${item.id}`} className="kb-evidence-list">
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
                              <p
                                className="font-mono"
                                style={{ fontSize: '10px', color: 'var(--ink-secondary)' }}
                              >
                                {ball.scoreboard.runs}/{ball.scoreboard.wickets} · #{ball.seq}
                              </p>
                            </div>
                          </div>
                        ))}
                        {resolved.missingSeqs.length > 0 ? (
                          <p
                            className="font-mono"
                            style={{
                              padding: '6px 8px',
                              fontSize: '11px',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            Other evidence seq:{' '}
                            {resolved.missingSeqs.map((s) => `#${String(s)}`).join(', ')}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p
                    className="font-mono"
                    style={{ marginTop: '4px', fontSize: '11px', color: 'var(--ink-secondary)' }}
                  >
                    No supporting deliveries
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
