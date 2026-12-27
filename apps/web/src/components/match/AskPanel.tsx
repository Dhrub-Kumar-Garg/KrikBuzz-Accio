'use client';

import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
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
import {
  extractTranscriptFromEvent,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorToMessage,
  speakText,
  stopSpeaking,
  VOICE_LANGUAGE_OPTIONS,
  type SpeechRecognitionLike,
  type VoiceLanguageCode,
} from '@/lib/speech';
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

  // Voice input / optional read-aloud state (detected client-side to avoid hydration mismatch).
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLanguageCode>('en-IN');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [autoRead, setAutoRead] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextRef = useRef<string>('');

  useEffect(() => {
    setVoiceSupported(isSpeechRecognitionSupported());
    setTtsSupported(isSpeechSynthesisSupported());
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      stopSpeaking();
    };
  }, []);

  const stopListening = (): void => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped recognition errors.
      }
      recognitionRef.current = null;
    }
    setListening(false);
  };

  const handleToggleMic = (): void => {
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    if (listening) {
      stopListening();
      return;
    }
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setVoiceSupported(false);
      return;
    }

    setVoiceError(null);
    baseTextRef.current = question.trim();

    try {
      const recognition = new Ctor();
      recognition.lang = voiceLang;
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const { combined } = extractTranscriptFromEvent(event);
        if (combined.length === 0) return;
        const prefix = baseTextRef.current;
        // Write directly into the editable textarea; never auto-submit.
        setQuestion(prefix.length > 0 ? `${prefix} ${combined}` : combined);
      };

      recognition.onerror = (event) => {
        const msg = mapSpeechErrorToMessage(event.error);
        if (msg) {
          setVoiceError(msg);
        }
        setListening(false);
        recognitionRef.current = null;
      };

      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      setVoiceError('Unable to start microphone input. Check permissions or type your question.');
      setListening(false);
      recognitionRef.current = null;
    }
  };

  const handleSpeakToggle = (item: AskHistoryItem): void => {
    if (speakingId === item.id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(item.id);
    const started = speakText(item.answer, voiceLang, () => {
      setSpeakingId((prev) => (prev === item.id ? null : prev));
    });
    if (!started) {
      setSpeakingId(null);
    }
  };

  const submitQuestion = async (rawQuestion: string): Promise<void> => {
    if (!match) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    if (listening) {
      stopListening();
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

      if (autoRead && ttsSupported) {
        setSpeakingId(entry.id);
        speakText(entry.answer, voiceLang, () => {
          setSpeakingId((prev) => (prev === entry.id ? null : prev));
        });
      }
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

  const activeLangLabel =
    VOICE_LANGUAGE_OPTIONS.find((opt) => opt.code === voiceLang)?.label ?? voiceLang;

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
        {voiceSupported || ttsSupported ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <label htmlFor="kb-ask-lang" className="sr-only">
                Voice language
              </label>
              <select
                id="kb-ask-lang"
                value={voiceLang}
                onChange={(event) => {
                  const next = event.target.value === 'hi-IN' ? 'hi-IN' : 'en-IN';
                  setVoiceLang(next);
                }}
                style={{
                  height: '28px',
                  padding: '0 8px',
                  backgroundColor: 'var(--surface)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: '12px',
                  color: 'var(--ink)',
                }}
              >
                {VOICE_LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>

              {voiceSupported ? (
                <Button
                  type="button"
                  variant={listening ? 'danger' : 'secondary'}
                  size="sm"
                  aria-pressed={listening}
                  disabled={asking}
                  onClick={handleToggleMic}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                    <line x1="12" x2="12" y1="19" y2="22" />
                  </svg>
                  {listening ? 'Stop mic' : 'Speak'}
                </Button>
              ) : null}
            </div>

            {ttsSupported ? (
              <label
                htmlFor="kb-ask-autoread"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '11px',
                  color: 'var(--ink-secondary)',
                  cursor: 'pointer',
                }}
              >
                <input
                  id="kb-ask-autoread"
                  type="checkbox"
                  checked={autoRead}
                  onChange={(event) => {
                    setAutoRead(event.target.checked);
                    if (!event.target.checked) {
                      stopSpeaking();
                      setSpeakingId(null);
                    }
                  }}
                />
                Read answers aloud
              </label>
            ) : null}
          </div>
        ) : null}

        {listening ? (
          <p className="font-mono" style={{ fontSize: '11px', color: 'var(--red-text)' }}>
            Listening ({activeLangLabel})… review transcript below before sending.
          </p>
        ) : null}
        {voiceError ? (
          <p className="kb-chat-inline-err" role="alert">
            {voiceError}
          </p>
        ) : null}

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
          hint="Review or edit any voice transcript before sending. Limit 10/min."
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
            const isSpeaking = speakingId === item.id;
            return (
              <article key={item.id} className="kb-panel">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 'var(--space-2)',
                  }}
                >
                  <p style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ink-secondary)' }}>
                    {item.question}
                  </p>
                  {ttsSupported ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-pressed={isSpeaking}
                      onClick={() => {
                        handleSpeakToggle(item);
                      }}
                    >
                      {isSpeaking ? 'Stop' : 'Read aloud'}
                    </Button>
                  ) : null}
                </div>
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
