import type { Pool } from "pg";

import type { UserRow } from "../../shared/types.js";

export class UsersRepository {
  constructor(private readonly pool: Pool) {}

  async findByUsername(username: string): Promise<UserRow | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT * FROM users WHERE username = $1 LIMIT 1`,
      [username],
    );

    return result.rows[0] ?? null;
  }

  async findById(id: number): Promise<UserRow | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT * FROM users WHERE id = $1 LIMIT 1`,
      [id],
    );

    return result.rows[0] ?? null;
  }

  async create(username: string, passwordHash: string): Promise<UserRow> {
    const result = await this.pool.query<UserRow>(
      `
      INSERT INTO users (username, password_hash)
      VALUES ($1, $2)
      RETURNING *
      `,
      [username, passwordHash],
    );

    return result.rows[0]!;
  }
}
