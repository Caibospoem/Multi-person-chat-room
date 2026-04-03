import type { Pool } from "pg";

export type RoomRow = {
  id: number;
  slug: string;
  name: string;
  owner_id: number | null;
  visibility: string;
};

export class RoomsRepository {
  constructor(private readonly pool: Pool) {}

  async getBySlug(slug: string): Promise<RoomRow | null> {
    const result = await this.pool.query<RoomRow>(
      `SELECT * FROM rooms WHERE slug = $1 LIMIT 1`,
      [slug],
    );

    return result.rows[0] ?? null;
  }

  async getOrCreateBySlug(slug: string): Promise<RoomRow> {
    const found = await this.getBySlug(slug);
    if (found) {
      return found;
    }

    const name = slug.charAt(0).toUpperCase() + slug.slice(1);
    const result = await this.pool.query<RoomRow>(
      `
      INSERT INTO rooms (slug, name, visibility)
      VALUES ($1, $2, 'public')
      ON CONFLICT (slug)
      DO UPDATE SET name = EXCLUDED.name
      RETURNING *
      `,
      [slug, name],
    );

    return result.rows[0]!;
  }

  async ensureMember(roomId: number, userId: number): Promise<void> {
    await this.pool.query(
      `
      INSERT INTO room_members (room_id, user_id)
      VALUES ($1, $2)
      ON CONFLICT (room_id, user_id) DO NOTHING
      `,
      [roomId, userId],
    );
  }

  async listRooms(): Promise<Array<{ slug: string; name: string; membercount: string }>> {
    const result = await this.pool.query<{
      slug: string;
      name: string;
      membercount: string;
    }>(
      `
      SELECT r.slug, r.name, COUNT(m.user_id)::text AS memberCount
      FROM rooms r
      LEFT JOIN room_members m ON m.room_id = r.id
      GROUP BY r.id
      ORDER BY r.slug ASC
      `,
    );

    return result.rows;
  }

  async listUsersByRoom(roomId: number): Promise<Array<{ id: number; username: string }>> {
    const result = await this.pool.query<{ id: number; username: string }>(
      `
      SELECT u.id, u.username
      FROM room_members rm
      INNER JOIN users u ON u.id = rm.user_id
      WHERE rm.room_id = $1
      ORDER BY u.username
      `,
      [roomId],
    );

    return result.rows;
  }
}
