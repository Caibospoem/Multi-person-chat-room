import { Pool } from "pg";

import { env } from "../config/env.js";

let pool: Pool | null = null;

export function getPostgresPool(): Pool {
  if (pool) {
    return pool;
  }

  pool = new Pool({
    connectionString: env.POSTGRES_URL,
  });

  return pool;
}

export async function closePostgres(): Promise<void> {
  if (!pool) {
    return;
  }

  await pool.end();
  pool = null;
}
