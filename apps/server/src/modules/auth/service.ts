import crypto from "node:crypto";

import type { Pool } from "pg";

import { env } from "../../config/env.js";
import type { UserRow } from "../../shared/types.js";
import { UsersRepository } from "../users/repository.js";

function hashSha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly usersRepository: UsersRepository,
  ) {}

  private hashPassword(password: string): string {
    return hashSha256(password);
  }

  private hashToken(token: string): string {
    return hashSha256(token);
  }

  async loginOrCreate(usernameRaw: string, password: string): Promise<{ token: string; user: UserRow }> {
    const username = normalizeUsername(usernameRaw);
    if (!username) {
      throw new Error("Username is required");
    }

    if (!password) {
      throw new Error("Password is required");
    }

    const passwordHash = this.hashPassword(password);
    let user = await this.usersRepository.findByUsername(username);

    if (!user) {
      user = await this.usersRepository.create(username, passwordHash);
    } else if (user.password_hash !== passwordHash) {
      throw new Error("Invalid username or password");
    }

    const token = crypto.randomUUID();
    const tokenHash = this.hashToken(token);

    await this.pool.query(
      `
      INSERT INTO user_sessions (user_id, token_hash, expires_at)
      VALUES ($1, $2, NOW() + ($3::text || ' hours')::interval)
      `,
      [user.id, tokenHash, String(env.SESSION_TTL_HOURS)],
    );

    return { token, user };
  }

  async validateToken(token: string): Promise<UserRow | null> {
    const tokenHash = this.hashToken(token);
    const result = await this.pool.query<UserRow>(
      `
      SELECT u.*
      FROM user_sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > NOW()
      LIMIT 1
      `,
      [tokenHash],
    );

    return result.rows[0] ?? null;
  }
}
