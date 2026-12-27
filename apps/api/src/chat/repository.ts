import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { ChatMessage } from '@krikbuzz/shared';

export interface ChatRepository {
  matchExists(matchId: string): Promise<boolean>;
  createMessage(
    matchId: string,
    userId: string,
    userName: string,
    text: string,
  ): Promise<ChatMessage>;
  listRecentMessages(matchId: string, limit: number): Promise<ChatMessage[]>;
}

interface ChatMessageRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: Date;
}

function mapChatRow(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresChatRepository implements ChatRepository {
  constructor(private readonly pool: Pool) {}

  async matchExists(matchId: string): Promise<boolean> {
    const result = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    return (result.rowCount ?? 0) > 0;
  }

  async createMessage(
    matchId: string,
    userId: string,
    userName: string,
    text: string,
  ): Promise<ChatMessage> {
    const id = crypto.randomUUID();
    const result = await this.pool.query<{ id: string; created_at: Date }>(
      `
      INSERT INTO chat_messages (id, match_id, user_id, text)
      VALUES ($1, $2, $3, $4)
      RETURNING id, created_at
      `,
      [id, matchId, userId, text],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to persist chat message');
    }
    return {
      id: row.id,
      matchId,
      userId,
      userName,
      text,
      createdAt: row.created_at.toISOString(),
    };
  }

  async listRecentMessages(matchId: string, limit: number): Promise<ChatMessage[]> {
    const result = await this.pool.query<ChatMessageRow>(
      `
      SELECT cm.id, cm.match_id, cm.user_id, u.name AS user_name, cm.text, cm.created_at
      FROM chat_messages cm
      JOIN users u ON u.id = cm.user_id
      WHERE cm.match_id = $1
      ORDER BY cm.created_at DESC, cm.id DESC
      LIMIT $2
      `,
      [matchId, limit],
    );
    return result.rows.reverse().map(mapChatRow);
  }
}
