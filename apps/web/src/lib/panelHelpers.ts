import type { Ball, Prediction } from '@krikbuzz/shared';

export type PredictionDisplayStatus = 'open' | 'locked' | 'scored' | 'void';

export const ASK_SUGGESTED_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer?',
  'Who is the best bowler?',
  'What is the run rate?',
  'Last wicket?',
  'Extras breakdown?',
] as const;

/**
 * Derives UI status for a prediction row:
 * server `scored` and `void` pass straight through, while `open` becomes `locked`
 * as soon as any ball exists for that prediction's (innings, over).
 */
export function derivePredictionDisplayStatus(
  prediction: Pick<Prediction, 'innings' | 'over' | 'status'>,
  balls: readonly Pick<Ball, 'innings' | 'over'>[],
): PredictionDisplayStatus {
  if (prediction.status === 'scored') return 'scored';
  if (prediction.status === 'void') return 'void';
  const started = balls.some(
    (ball) => ball.innings === prediction.innings && ball.over === prediction.over,
  );
  return started ? 'locked' : 'open';
}

export function computeCyclePredictionPoints(
  predictions: readonly Pick<Prediction, 'status' | 'points'>[],
): number {
  let total = 0;
  for (const item of predictions) {
    if (item.status === 'scored' && item.points !== null) {
      total += item.points;
    }
  }
  return total;
}

export function resolveEvidenceBalls(
  evidenceSeqs: readonly number[],
  balls: readonly Ball[],
): { matched: Ball[]; missingSeqs: number[] } {
  const bySeq = new Map<number, Ball>();
  for (const ball of balls) {
    bySeq.set(ball.seq, ball);
  }
  const matched: Ball[] = [];
  const missingSeqs: number[] = [];
  const seen = new Set<number>();

  for (const seq of evidenceSeqs) {
    if (seen.has(seq)) continue;
    seen.add(seq);
    const ball = bySeq.get(seq);
    if (ball) {
      matched.push(ball);
    } else {
      missingSeqs.push(seq);
    }
  }

  matched.sort((a, b) => a.seq - b.seq);
  return { matched, missingSeqs };
}

export function formatChatApiError(
  status: number,
  message: string,
  details: unknown,
  retryAfterSeconds: number | null,
): { code: '422' | '429' | 'other'; text: string } {
  if (status === 422) {
    const reason =
      typeof details === 'object' &&
      details !== null &&
      'reason' in details &&
      typeof (details as { reason?: unknown }).reason === 'string'
        ? (details as { reason: string }).reason
        : null;
    return {
      code: '422',
      text: reason
        ? `Blocked by moderation (${reason}). Edit your message and try again.`
        : 'Blocked by moderation. Edit your message and try again.',
    };
  }
  if (status === 429) {
    const suffix =
      retryAfterSeconds !== null && retryAfterSeconds > 0
        ? ` Try again in ${String(Math.ceil(retryAfterSeconds))}s.`
        : ' Wait a moment and try again.';
    return {
      code: '429',
      text: `Rate limit reached (5 messages per 10 seconds).${suffix}`,
    };
  }
  return { code: 'other', text: message };
}
