'use client';

import { useState, type SyntheticEvent } from 'react';
import { Badge, Button, ErrorNotice, SectionHeader, Textarea } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

export function AskPanel() {
  const { match } = useMatch();
  const { user, token, api } = useAuth();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!match) return;
    if (!user || !token) {
      setError('Sign in to ask questions about the match.');
      return;
    }
    const trimmed = question.trim();
    if (trimmed.length === 0) return;

    setAsking(true);
    setError(null);
    try {
      const res = await api.askMatch(match.id, { question: trimmed }, { token });
      setAnswer(res.answer);
      setEvidence(res.evidence);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to answer right now.');
      }
    } finally {
      setAsking(false);
    }
  };

  return (
    <section
      aria-label="Ask the match"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader title="Ask the Match" meta="Grounded stats only" />

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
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
          hint="Answers are computed directly from stored deliveries. Limit 10/min."
        />
        <Button type="submit" variant="primary" size="sm" loading={asking} disabled={!user}>
          Ask
        </Button>
      </form>

      {error ? <ErrorNotice title="Ask error" message={error} /> : null}

      {answer ? (
        <article className="kb-panel" aria-live="polite">
          <p style={{ fontSize: '13px', color: 'var(--ink)' }}>{answer}</p>
          {evidence.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 'var(--space-1)',
                marginTop: 'var(--space-2)',
              }}
            >
              <span className="kb-stat-label" style={{ marginRight: 'var(--space-1)' }}>
                Evidence seq
              </span>
              {evidence.map((seq) => (
                <Badge key={seq} tone="neutral">
                  #{seq}
                </Badge>
              ))}
            </div>
          ) : null}
        </article>
      ) : null}
    </section>
  );
}
