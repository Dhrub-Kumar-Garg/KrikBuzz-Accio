'use client';

import { useState, type SyntheticEvent } from 'react';
import { Button, EmptyState, ErrorNotice, SectionHeader, Textarea } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatPanel() {
  const { match, chatMessages } = useMatch();
  const { user, token, api } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!match) return;
    if (!user || !token) {
      setError('Sign in to post in fan chat.');
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    setSending(true);
    setError(null);
    try {
      await api.sendChatMessage(match.id, { text: trimmed }, { token });
      setText('');
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setError('Blocked by moderation.');
        } else if (err.status === 429) {
          const retry = err.retryAfterSeconds ? ` Retry in ${String(err.retryAfterSeconds)}s.` : '';
          setError(`Rate limit reached (5 messages / 10s).${retry}`);
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to send message.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="Fan chat"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader title="Fan Chat" meta={`${String(chatMessages.length)} msgs`} />

      {chatMessages.length === 0 ? (
        <EmptyState
          title="No messages yet"
          description="Moderated fan chat appears here in real time."
        />
      ) : (
        <div className="kb-chat-list" role="log" aria-live="polite" aria-label="Chat messages">
          {chatMessages.map((msg) => (
            <div key={msg.id} className="kb-chat-item">
              <div className="kb-chat-head">
                <span className="kb-chat-author">{msg.userName}</span>
                <span className="kb-chat-time">{formatShortTime(msg.createdAt)}</span>
              </div>
              <p className="kb-chat-text">{msg.text}</p>
            </div>
          ))}
        </div>
      )}

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
      >
        <Textarea
          id="kb-chat-input"
          label="Message"
          placeholder={user ? 'Write a message (max 280 chars)' : 'Sign in to join chat'}
          maxLength={280}
          value={text}
          disabled={!user || sending}
          onChange={(event) => {
            setText(event.target.value);
          }}
          hint={`${String(text.length)}/280 · 5 messages per 10s`}
        />
        {error ? <ErrorNotice title="Chat notice" message={error} /> : null}
        <Button type="submit" variant="primary" size="sm" loading={sending} disabled={!user}>
          Send
        </Button>
      </form>
    </section>
  );
}
