import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';

export const pushKeysSchema = z.object({
  p256dh: z.string().trim().min(1).max(256),
  auth: z.string().trim().min(1).max(128),
});
export type PushKeys = z.infer<typeof pushKeysSchema>;

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  keys: PushKeys;
  createdAt: string;
}

export interface PushRepository {
  upsertSubscription(
    userId: string,
    subscription: { endpoint: string; keys: PushKeys },
  ): Promise<PushSubscriptionRecord>;
  deleteSubscription(userId: string, endpoint: string): Promise<boolean>;
  deleteByEndpoint(endpoint: string): Promise<boolean>;
  listByUser(userId: string): Promise<PushSubscriptionRecord[]>;
  listAll(): Promise<PushSubscriptionRecord[]>;
}

interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  keys: unknown;
  created_at: Date;
}

function mapRow(row: PushSubscriptionRow): PushSubscriptionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    endpoint: row.endpoint,
    keys: pushKeysSchema.parse(row.keys),
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresPushRepository implements PushRepository {
  constructor(private readonly pool: Pool) {}

  async upsertSubscription(
    userId: string,
    subscription: { endpoint: string; keys: PushKeys },
  ): Promise<PushSubscriptionRecord> {
    const id = crypto.randomUUID();
    const result = await this.pool.query<PushSubscriptionRow>(
      `
      INSERT INTO push_subscriptions (id, user_id, endpoint, keys)
      VALUES ($1, $2, $3, $4::jsonb)
      ON CONFLICT (endpoint) DO UPDATE
        SET user_id = EXCLUDED.user_id,
            keys = EXCLUDED.keys
      RETURNING id, user_id, endpoint, keys, created_at
      `,
      [id, userId, subscription.endpoint, JSON.stringify(subscription.keys)],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to save push subscription');
    }
    return mapRow(row);
  }

  async deleteSubscription(userId: string, endpoint: string): Promise<boolean> {
    const result = await this.pool.query(
      'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
      [userId, endpoint],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async deleteByEndpoint(endpoint: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [
      endpoint,
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  async listByUser(userId: string): Promise<PushSubscriptionRecord[]> {
    const result = await this.pool.query<PushSubscriptionRow>(
      `
      SELECT id, user_id, endpoint, keys, created_at
      FROM push_subscriptions
      WHERE user_id = $1
      ORDER BY created_at DESC
      `,
      [userId],
    );
    return result.rows.map(mapRow);
  }

  async listAll(): Promise<PushSubscriptionRecord[]> {
    const result = await this.pool.query<PushSubscriptionRow>(
      `
      SELECT id, user_id, endpoint, keys, created_at
      FROM push_subscriptions
      ORDER BY created_at DESC
      `,
    );
    return result.rows.map(mapRow);
  }
}
