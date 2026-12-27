import type { Pool } from 'pg';
import type { PublicUser, Role } from '@krikbuzz/shared';

export interface StoredUser extends PublicUser {
  passwordHash: string;
}

export interface CreateUserInput {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('Email already registered');
    this.name = 'DuplicateEmailError';
  }
}

export interface UserRepository {
  create(input: CreateUserInput): Promise<PublicUser>;
  findByEmail(email: string): Promise<StoredUser | null>;
  findById(id: string): Promise<PublicUser | null>;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: Date;
}

interface PgErrorShape {
  code?: string;
}

function isPgUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as PgErrorShape).code === '23505';
}

function mapPublicUser(
  row: Pick<UserRow, 'id' | 'email' | 'name' | 'role' | 'created_at'>,
): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: CreateUserInput): Promise<PublicUser> {
    try {
      const result = await this.pool.query<Omit<UserRow, 'password_hash'>>(
        `
        INSERT INTO users (id, email, name, password_hash, role)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, email, name, role, created_at
        `,
        [input.id, input.email, input.name, input.passwordHash, input.role],
      );
      const row = result.rows[0];
      if (!row) {
        throw new Error('Failed to create user record');
      }
      return mapPublicUser(row);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new DuplicateEmailError();
      }
      throw error;
    }
  }

  async findByEmail(email: string): Promise<StoredUser | null> {
    const result = await this.pool.query<UserRow>(
      `
      SELECT id, email, name, password_hash, role, created_at
      FROM users
      WHERE email = $1
      LIMIT 1
      `,
      [email],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      ...mapPublicUser(row),
      passwordHash: row.password_hash,
    };
  }

  async findById(id: string): Promise<PublicUser | null> {
    const result = await this.pool.query<Omit<UserRow, 'password_hash'>>(
      `
      SELECT id, email, name, role, created_at
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [id],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return mapPublicUser(row);
  }
}
