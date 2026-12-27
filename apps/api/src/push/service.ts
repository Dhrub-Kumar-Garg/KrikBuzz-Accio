import type { Redis } from 'ioredis';
import * as webpush from 'web-push';
import type { PersistedBall } from '../simulator/engine.js';
import type { PushRepository, PushSubscriptionRecord } from './repository.js';

export const WICKET_PUSH_COOLDOWN_SECONDS = 120;
export const WICKET_DEDUPE_TTL_SECONDS = 86_400;
const MAX_PUSH_QUEUE_SIZE = 50;

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export type PushSendResult = { ok: true } | { ok: false; statusCode?: number; error: string };

export interface PushSender {
  send(
    subscription: PushSubscriptionRecord,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult>;
}

export interface PushGuardStore {
  /** Atomically returns true only when `key` did not already exist, setting TTL in seconds. */
  claimOnce(key: string, ttlSeconds: number): Promise<boolean>;
}

export class RedisPushGuardStore implements PushGuardStore {
  constructor(private readonly redis: Redis) {}

  async claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
    if (this.redis.status === 'wait') {
      await this.redis.connect();
    }
    const result = await this.redis.set(key, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }
}

export class WebPushSender implements PushSender {
  constructor(vapid: { subject: string; publicKey: string; privateKey: string }) {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  async send(
    subscription: PushSubscriptionRecord,
    payload: PushNotificationPayload,
  ): Promise<PushSendResult> {
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: subscription.keys,
        },
        JSON.stringify(payload),
        { TTL: 60 },
      );
      return { ok: true };
    } catch (error: unknown) {
      const statusCode =
        typeof error === 'object' &&
        error !== null &&
        'statusCode' in error &&
        typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : undefined;
      const message = error instanceof Error ? error.message : 'Push delivery failed';
      return statusCode !== undefined
        ? { ok: false, statusCode, error: message }
        : { ok: false, error: message };
    }
  }
}

export interface SendBatchSummary {
  sent: number;
  removed: number;
  failed: number;
  skippedCooldown: number;
}

export interface WicketPushWorkerOptions {
  repository: PushRepository;
  sender: PushSender | null;
  guard: PushGuardStore;
  isLeader: () => boolean;
  cooldownSeconds?: number;
  dedupeTtlSeconds?: number;
  logger?: Pick<Console, 'warn'>;
}

function formatWicketPayload(ball: PersistedBall): PushNotificationPayload {
  const dismissal = ball.wicketType ? ball.wicketType.replace('_', ' ') : 'out';
  const batter = ball.playerOut ?? ball.batter;
  return {
    title: `Wicket! ${ball.battingTeam} ${String(ball.scoreboard.runs)}/${String(ball.scoreboard.wickets)}`,
    body: `${batter} (${dismissal}) off ${ball.bowler} · ${ball.scoreboard.overs} ov`,
    url: '/',
    tag: `wicket-${ball.matchId}-${String(ball.seq)}`,
  };
}

/**
 * Asynchronous lock-holder-only wicket alert dispatcher.
 * Enforces once-per-wicket dedupe, 2-minute per-user cooldown (demo loops), and 404/410 cleanup.
 */
export class WicketPushWorker {
  private readonly queue: PersistedBall[] = [];
  private readonly seenLocal = new Set<string>();
  private readonly cooldownSeconds: number;
  private readonly dedupeTtlSeconds: number;
  private readonly logger: Pick<Console, 'warn'>;
  private draining = false;
  private activeDrain: Promise<void> | null = null;

  constructor(private readonly options: WicketPushWorkerOptions) {
    this.cooldownSeconds = options.cooldownSeconds ?? WICKET_PUSH_COOLDOWN_SECONDS;
    this.dedupeTtlSeconds = options.dedupeTtlSeconds ?? WICKET_DEDUPE_TTL_SECONDS;
    this.logger = options.logger ?? console;
  }

  enqueue(ball: PersistedBall): void {
    if (!ball.isWicket || !this.options.sender || !this.options.isLeader()) {
      return;
    }
    const key = `${ball.matchId}:${String(ball.seq)}`;
    if (this.seenLocal.has(key)) {
      return;
    }
    if (this.queue.length >= MAX_PUSH_QUEUE_SIZE) {
      this.logger.warn('Dropping wicket push event because queue is full');
      return;
    }
    this.seenLocal.add(key);
    this.queue.push(ball);
    this.scheduleDrain();
  }

  async flush(): Promise<void> {
    if (this.activeDrain) {
      await this.activeDrain;
    }
  }

  private scheduleDrain(): void {
    if (this.draining) return;
    this.draining = true;
    const drainPromise = this.drain().finally(() => {
      this.draining = false;
      this.activeDrain = null;
      if (this.queue.length > 0) {
        this.scheduleDrain();
      }
    });
    this.activeDrain = drainPromise;
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const ball = this.queue.shift();
      if (!ball) continue;
      try {
        await this.deliverWicketBall(ball);
      } catch (error: unknown) {
        this.logger.warn('Wicket push delivery error:', error);
      }
    }
  }

  async deliverWicketBall(ball: PersistedBall): Promise<SendBatchSummary> {
    const summary: SendBatchSummary = { sent: 0, removed: 0, failed: 0, skippedCooldown: 0 };
    if (!ball.isWicket || !this.options.sender || !this.options.isLeader()) {
      return summary;
    }

    const dedupeKey = `krikbuzz:push:wicket:${ball.matchId}:${String(ball.seq)}`;
    const claimedWicket = await this.options.guard.claimOnce(dedupeKey, this.dedupeTtlSeconds);
    if (!claimedWicket) {
      return summary;
    }

    const subscriptions = await this.options.repository.listAll();
    if (subscriptions.length === 0) {
      return summary;
    }

    const byUser = new Map<string, PushSubscriptionRecord[]>();
    for (const sub of subscriptions) {
      const list = byUser.get(sub.userId) ?? [];
      list.push(sub);
      byUser.set(sub.userId, list);
    }

    const payload = formatWicketPayload(ball);
    for (const [userId, userSubs] of byUser.entries()) {
      const cooldownKey = `krikbuzz:push:cooldown:${userId}`;
      const allowed = await this.options.guard.claimOnce(cooldownKey, this.cooldownSeconds);
      if (!allowed) {
        summary.skippedCooldown += userSubs.length;
        continue;
      }

      for (const sub of userSubs) {
        const res = await this.options.sender.send(sub, payload);
        if (res.ok) {
          summary.sent += 1;
        } else if (res.statusCode === 404 || res.statusCode === 410) {
          await this.options.repository.deleteByEndpoint(sub.endpoint);
          summary.removed += 1;
        } else {
          summary.failed += 1;
        }
      }
    }

    return summary;
  }

  async sendTestToUser(userId: string): Promise<SendBatchSummary> {
    const summary: SendBatchSummary = { sent: 0, removed: 0, failed: 0, skippedCooldown: 0 };
    if (!this.options.sender) {
      return summary;
    }

    const subscriptions = await this.options.repository.listByUser(userId);
    const payload: PushNotificationPayload = {
      title: 'Krikbuzz Live — Test Alert',
      body: 'Wicket push notifications are enabled on this device.',
      url: '/',
      tag: `test-${String(Date.now())}`,
    };

    for (const sub of subscriptions) {
      const res = await this.options.sender.send(sub, payload);
      if (res.ok) {
        summary.sent += 1;
      } else if (res.statusCode === 404 || res.statusCode === 410) {
        await this.options.repository.deleteByEndpoint(sub.endpoint);
        summary.removed += 1;
      } else {
        summary.failed += 1;
      }
    }

    return summary;
  }
}
