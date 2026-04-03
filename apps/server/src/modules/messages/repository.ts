import type { Db } from "mongodb";

export type RoomMessageDoc = {
  message_id: string;
  room_id: number;
  room_slug: string;
  sender_id: number;
  sender_name_snapshot: string;
  text: string;
  created_at: Date;
};

export type PrivateMessageDoc = {
  message_id: string;
  from_user_id: number;
  from_username_snapshot: string;
  to_user_id: number;
  to_username_snapshot: string;
  conversation_key: string;
  text: string;
  created_at: Date;
};

export class MessagesRepository {
  constructor(private readonly db: Db) {}

  private get roomMessages() {
    return this.db.collection<RoomMessageDoc>("room_messages");
  }

  private get privateMessages() {
    return this.db.collection<PrivateMessageDoc>("private_messages");
  }

  async ensureIndexes(): Promise<void> {
    await this.roomMessages.createIndex({ message_id: 1 }, { unique: true });
    await this.roomMessages.createIndex({ room_id: 1, created_at: -1 });

    await this.privateMessages.createIndex({ message_id: 1 }, { unique: true });
    await this.privateMessages.createIndex({ conversation_key: 1, created_at: -1 });
  }

  async saveRoomMessage(doc: RoomMessageDoc): Promise<void> {
    await this.roomMessages.insertOne(doc);
  }

  async getRecentRoomMessages(roomId: number, limit: number): Promise<RoomMessageDoc[]> {
    const rows = await this.roomMessages
      .find({ room_id: roomId })
      .sort({ created_at: -1 })
      .limit(limit)
      .toArray();

    return rows.reverse();
  }

  async savePrivateMessage(doc: PrivateMessageDoc): Promise<void> {
    await this.privateMessages.insertOne(doc);
  }
}
