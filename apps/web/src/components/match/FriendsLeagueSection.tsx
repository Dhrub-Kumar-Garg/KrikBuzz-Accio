'use client';

import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { z } from 'zod';
import { leaderboardEntrySchema, type LeaderboardEntry } from '@krikbuzz/shared';
import { Badge, Button, EmptyState, ErrorNotice, Input, Skeleton } from '@/components/ui';
import { getApiBaseUrl } from '@/lib/env';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

const leagueSummarySchema = z.object({
  id: z.string().uuid(),
  matchId: z.string(),
  name: z.string(),
  code: z.string(),
  memberCount: z.number().int().nonnegative(),
  createdBy: z.string().uuid(),
  createdAt: z.string().datetime(),
});

type LeagueSummary = z.infer<typeof leagueSummarySchema>;

const leaguesListResponseSchema = z.object({
  leagues: z.array(leagueSummarySchema),
});

const leagueResponseSchema = z.object({
  league: leagueSummarySchema,
});

const leagueLeaderboardResponseSchema = z.object({
  league: leagueSummarySchema,
  leaderboard: z.array(leaderboardEntrySchema),
});

const apiErrorSchema = z.object({
  error: z.string(),
});

/**
 * Private friends league UI: create a league, join by code, and view member standings
 * using existing prediction points (membership strictly enforced server-side).
 */
export function FriendsLeagueSection() {
  const { match, lastOverScored } = useMatch();
  const { user, token, openAuthDialog } = useAuth();
  const apiBase = getApiBaseUrl();

  const [leagues, setLeagues] = useState<LeagueSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedLeague, setSelectedLeague] = useState<LeagueSummary | null>(null);
  const [standings, setStandings] = useState<LeaderboardEntry[]>([]);
  const [loadingStandings, setLoadingStandings] = useState(false);

  const [createName, setCreateName] = useState('');
  const [creating, setCreating] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLeagues = useCallback(async (): Promise<void> => {
    if (!match || !token) {
      setLeagues([]);
      setSelectedId(null);
      setSelectedLeague(null);
      setStandings([]);
      return;
    }
    setLoadingList(true);
    try {
      const res = await fetch(`${apiBase}/api/matches/${encodeURIComponent(match.id)}/leagues`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const parsed = leaguesListResponseSchema.safeParse((await res.json()) as unknown);
      if (parsed.success) {
        setLeagues(parsed.data.leagues);
        setSelectedId((prev) =>
          prev && parsed.data.leagues.some((l) => l.id === prev)
            ? prev
            : (parsed.data.leagues[0]?.id ?? null),
        );
      }
    } catch {
      // Leave existing list intact on transient failure.
    } finally {
      setLoadingList(false);
    }
  }, [apiBase, match, token]);

  const loadStandings = useCallback(
    async (leagueId: string): Promise<void> => {
      if (!match || !token) return;
      setLoadingStandings(true);
      setError(null);
      try {
        const res = await fetch(
          `${apiBase}/api/matches/${encodeURIComponent(match.id)}/leagues/${encodeURIComponent(leagueId)}/leaderboard`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          },
        );
        const json = (await res.json()) as unknown;
        if (!res.ok) {
          const parsedErr = apiErrorSchema.safeParse(json);
          setError(parsedErr.success ? parsedErr.data.error : 'Unable to load league standings.');
          setStandings([]);
          return;
        }
        const parsed = leagueLeaderboardResponseSchema.safeParse(json);
        if (parsed.success) {
          setSelectedLeague(parsed.data.league);
          setStandings(parsed.data.leaderboard);
        }
      } catch {
        setError('Unable to load league standings.');
      } finally {
        setLoadingStandings(false);
      }
    },
    [apiBase, match, token],
  );

  useEffect(() => {
    void loadLeagues();
  }, [loadLeagues]);

  useEffect(() => {
    if (selectedId) {
      void loadStandings(selectedId);
    }
  }, [selectedId, loadStandings, lastOverScored?.over]);

  const handleCreate = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!match) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    const trimmed = createName.trim();
    if (trimmed.length === 0) return;

    setCreating(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/matches/${encodeURIComponent(match.id)}/leagues`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = (await res.json()) as unknown;
      if (!res.ok) {
        const parsedErr = apiErrorSchema.safeParse(json);
        setError(parsedErr.success ? parsedErr.data.error : 'Could not create league.');
        return;
      }
      const parsed = leagueResponseSchema.safeParse(json);
      if (parsed.success) {
        setCreateName('');
        setFeedback(`Created "${parsed.data.league.name}" · Code: ${parsed.data.league.code}`);
        await loadLeagues();
        setSelectedId(parsed.data.league.id);
      }
    } catch {
      setError('Could not create league.');
    } finally {
      setCreating(false);
    }
  };

  const handleJoin = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!match) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length === 0) return;

    setJoining(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `${apiBase}/api/matches/${encodeURIComponent(match.id)}/leagues/join`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ code: cleaned }),
        },
      );
      const json = (await res.json()) as unknown;
      if (!res.ok) {
        const parsedErr = apiErrorSchema.safeParse(json);
        setError(parsedErr.success ? parsedErr.data.error : 'Could not join league.');
        return;
      }
      const parsed = leagueResponseSchema.safeParse(json);
      if (parsed.success) {
        setJoinCode('');
        setFeedback(`Joined "${parsed.data.league.name}".`);
        await loadLeagues();
        setSelectedId(parsed.data.league.id);
      }
    } catch {
      setError('Could not join league.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div
      style={{
        borderTop: 'var(--hairline)',
        paddingTop: 'var(--space-3)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
      }}
      role="region"
      aria-label="Friends leagues"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span className="kb-stat-label">Friends league</span>
        <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
          {leagues.length} joined
        </span>
      </div>

      {!user ? (
        <div
          className="kb-panel"
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
        >
          <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
            Sign in to create a private league, join friends by code, and compare prediction points.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              openAuthDialog('login');
            }}
          >
            Sign in for leagues
          </Button>
        </div>
      ) : (
        <>
          <form
            onSubmit={(event) => {
              void handleCreate(event);
            }}
            style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end' }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <Input
                id="kb-league-name"
                label="Create league"
                placeholder="Weekend XI"
                maxLength={60}
                value={createName}
                onChange={(event) => {
                  setCreateName(event.target.value);
                }}
              />
            </div>
            <Button type="submit" variant="primary" size="sm" loading={creating}>
              Create
            </Button>
          </form>

          <form
            onSubmit={(event) => {
              void handleJoin(event);
            }}
            style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end' }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <Input
                id="kb-league-code"
                label="Join by code"
                placeholder="KRIK27"
                maxLength={10}
                value={joinCode}
                onChange={(event) => {
                  setJoinCode(event.target.value.toUpperCase());
                }}
              />
            </div>
            <Button type="submit" variant="secondary" size="sm" loading={joining}>
              Join
            </Button>
          </form>

          {feedback ? (
            <p style={{ fontSize: '12px', color: 'var(--green-text)', fontWeight: 600 }}>
              {feedback}
            </p>
          ) : null}
          {error ? <ErrorNotice title="League error" message={error} /> : null}

          {loadingList && leagues.length === 0 ? (
            <Skeleton width="100%" height="32px" ariaLabel="Loading leagues" />
          ) : leagues.length === 0 ? (
            <EmptyState
              title="No friends leagues yet"
              description="Create a league and share the 6-character code, or join one above."
            />
          ) : (
            <>
              <div className="kb-chip-row" role="group" aria-label="Your leagues">
                {leagues.map((league) => {
                  const isActive = league.id === selectedId;
                  return (
                    <button
                      key={league.id}
                      type="button"
                      className="kb-chip-btn"
                      aria-pressed={isActive}
                      style={
                        isActive
                          ? {
                              backgroundColor: 'var(--ink)',
                              color: 'var(--bg)',
                              borderColor: 'var(--ink)',
                            }
                          : undefined
                      }
                      onClick={() => {
                        setSelectedId(league.id);
                      }}
                    >
                      {league.name} ({league.memberCount})
                    </button>
                  );
                })}
              </div>

              {selectedLeague ? (
                <div
                  className="kb-panel"
                  style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <strong style={{ fontSize: '13px' }}>{selectedLeague.name}</strong>
                    <span
                      className="font-mono"
                      style={{
                        fontSize: '11px',
                        padding: '2px 6px',
                        backgroundColor: 'var(--surface-subtle)',
                        border: 'var(--hairline)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      Code: {selectedLeague.code}
                    </span>
                  </div>

                  {loadingStandings && standings.length === 0 ? (
                    <Skeleton width="100%" height="48px" ariaLabel="Loading league standings" />
                  ) : standings.length === 0 ? (
                    <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                      No members yet.
                    </p>
                  ) : (
                    <div className="kb-table-wrap">
                      <table className="kb-table kb-table--compact">
                        <caption className="sr-only">
                          {selectedLeague.name} member standings
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">#</th>
                            <th scope="col">Member</th>
                            <th scope="col" className="is-num">
                              Pts
                            </th>
                            <th scope="col" className="is-num">
                              Exact
                            </th>
                            <th scope="col" className="is-num">
                              Tot
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {standings.map((entry) => {
                            const isSelf = user.id === entry.userId;
                            return (
                              <tr
                                key={entry.userId}
                                className={isSelf ? 'kb-row-self' : undefined}
                                aria-current={isSelf ? 'true' : undefined}
                              >
                                <td className="font-mono">{entry.rank}</td>
                                <td style={{ fontWeight: isSelf ? 700 : 600 }}>
                                  <span>{entry.name}</span>{' '}
                                  {isSelf ? <Badge tone="live">You</Badge> : null}
                                </td>
                                <td className="is-num" style={{ fontWeight: 700 }}>
                                  {entry.points}
                                </td>
                                <td className="is-num">{entry.exactHits}</td>
                                <td className="is-num">{entry.totalPredictions}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </div>
  );
}
