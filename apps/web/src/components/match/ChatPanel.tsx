'use client';

import { useState, type SyntheticEvent } from 'react';
import { Button, EmptyState, SectionHeader, Textarea } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { formatChatApiError } from '@/lib/panelHelpers';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatPanel() {
  const { match, chatMessages, tvDelaySeconds, upsertChatMessage } = useMatch();
  const { user, token, api, openAuthDialog } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [inlineError, setInlineError] = useState<{
    code: '422' | '429' | 'other';
    text: string;
  } | null>(null);

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!match) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    setSending(true);
    setInlineError(null);
    try {
      const response = await api.sendChatMessage(match.id, { text: trimmed }, { token });
      // Insert immediately and dedupe by id when the WebSocket echo arrives.
      upsertChatMessage(response.message);
      setText('');
    } catch (err: unknown) {
      // Strictly preserve the user's draft text on failure.
      if (err instanceof ApiError) {
        setInlineError(
          formatChatApiError(err.status, err.message, err.details, err.retryAfterSeconds),
        );
      } else {
        setInlineError({ code: 'other', text: 'Unable to send message. Draft preserved.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="Fan chat"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
    >
      <SectionHeader
        title="Fan Chat"
        meta={`${String(chatMessages.length)} msgs${tvDelaySeconds > 0 ? ` · Delayed ${String(tvDelaySeconds)}s` : ''}`}
      />

      {chatMessages.length === 0 ? (
        <EmptyState
          title="No messages yet"
          description="Moderated fan chat appears here in real time."
        />
      ) : (
        <div
          className="kb-chat-list kb-chat-list--dense"
          role="log"
          aria-live="polite"
          aria-label="Chat messages"
        >
          {chatMessages.map((msg) => (
            <div key={msg.id} className="kb-chat-item--dense">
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
          hint={`${String(text.length)}/280 · 5 msgs / 10s`}
        />
        {inlineError ? (
          <p className="kb-chat-inline-err" role="alert" data-error-code={inlineError.code}>
            {inlineError.text}
          </p>
        ) : null}
        {user ? (
          <Button type="submit" variant="primary" size="sm" loading={sending}>
            Send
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
            Sign in to chat
          </Button>
        )}
      </form>
    </section>
  );
}
