import crypto from "node:crypto";

import type { ClientEvent, RoomMessage, ServerEvent } from "@socket/shared";
import type WebSocket from "ws";

import { env } from "../../config/env.js";
import { UsersRepository } from "../users/repository.js";
import { MessagesRepository } from "../messages/repository.js";
import { RoomsRepository } from "../rooms/repository.js";

type Session = {
  socket: WebSocket;
  userId: number;
  username: string;
  roomId: number;
  roomSlug: string;
  recentMessageTimes: number[];
};

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeRoom(room: string): string {
  return room.trim().toLowerCase();
}

function validRoom(room: string): boolean {
  return /^[a-z0-9_-]{2,24}$/.test(room);
}

export class ChatService {
  private readonly sessions = new Map<WebSocket, Session>();
  private readonly roomSockets = new Map<string, Set<WebSocket>>();
  private readonly userSockets = new Map<number, Set<WebSocket>>();

  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly roomsRepository: RoomsRepository,
    private readonly messagesRepository: MessagesRepository,
  ) {}

  private send(socket: WebSocket, event: ServerEvent): void {
    if (socket.readyState !== 1) {
      return;
    }

    socket.send(JSON.stringify(event));
  }

  private broadcastRoom(roomSlug: string, event: ServerEvent): void {
    const sockets = this.roomSockets.get(roomSlug);
    if (!sockets) {
      return;
    }

    for (const socket of sockets) {
      this.send(socket, event);
    }
  }

  private canSendMessage(session: Session): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now() / 1000;
    const windowStart = now - env.RATE_LIMIT_WINDOW_SECONDS;
    session.recentMessageTimes = session.recentMessageTimes.filter((ts) => ts >= windowStart);

    if (session.recentMessageTimes.length >= env.RATE_LIMIT_MAX_MESSAGES) {
      const oldest = session.recentMessageTimes[0] ?? now;
      const retryAfterSec = Math.max(0, env.RATE_LIMIT_WINDOW_SECONDS - (now - oldest));
      return { allowed: false, retryAfterSec };
    }

    session.recentMessageTimes.push(now);
    return { allowed: true, retryAfterSec: 0 };
  }

  private attachToRoom(socket: WebSocket, roomSlug: string): void {
    if (!this.roomSockets.has(roomSlug)) {
      this.roomSockets.set(roomSlug, new Set());
    }

    this.roomSockets.get(roomSlug)!.add(socket);
  }

  private detachFromRoom(socket: WebSocket, roomSlug: string): void {
    const sockets = this.roomSockets.get(roomSlug);
    if (!sockets) {
      return;
    }

    sockets.delete(socket);
    if (sockets.size === 0) {
      this.roomSockets.delete(roomSlug);
    }
  }

  private attachUserSocket(socket: WebSocket, userId: number): void {
    if (!this.userSockets.has(userId)) {
      this.userSockets.set(userId, new Set());
    }

    this.userSockets.get(userId)!.add(socket);
  }

  private detachUserSocket(socket: WebSocket, userId: number): void {
    const sockets = this.userSockets.get(userId);
    if (!sockets) {
      return;
    }

    sockets.delete(socket);
    if (sockets.size === 0) {
      this.userSockets.delete(userId);
    }
  }

  private async sendRoomHistory(socket: WebSocket, roomId: number, roomSlug: string): Promise<void> {
    const rows = await this.messagesRepository.getRecentRoomMessages(roomId, env.ROOM_HISTORY_LIMIT);
    const messages: RoomMessage[] = rows.map((row) => ({
      id: row.message_id,
      room: row.room_slug,
      from: row.sender_name_snapshot,
      fromUserId: row.sender_id,
      text: row.text,
      ts: row.created_at.toISOString(),
    }));

    this.send(socket, {
      type: "room_history",
      room: roomSlug,
      limit: env.ROOM_HISTORY_LIMIT,
      messages,
    });
  }

  async registerConnection(socket: WebSocket, user: { id: number; username: string }): Promise<void> {
    const lobby = await this.roomsRepository.getOrCreateBySlug("lobby");
    await this.roomsRepository.ensureMember(lobby.id, user.id);

    const session: Session = {
      socket,
      userId: user.id,
      username: user.username,
      roomId: lobby.id,
      roomSlug: lobby.slug,
      recentMessageTimes: [],
    };

    this.sessions.set(socket, session);
    this.attachToRoom(socket, lobby.slug);
    this.attachUserSocket(socket, user.id);

    this.send(socket, {
      type: "auth_ok",
      user: { id: user.id, username: user.username },
      room: lobby.slug,
      text: "Connected to chat",
    });

    await this.sendRoomHistory(socket, lobby.id, lobby.slug);
  }

  unregisterConnection(socket: WebSocket): void {
    const session = this.sessions.get(socket);
    if (!session) {
      return;
    }

    this.detachFromRoom(socket, session.roomSlug);
    this.detachUserSocket(socket, session.userId);
    this.sessions.delete(socket);
  }

  async handleClientEvent(socket: WebSocket, event: ClientEvent): Promise<void> {
    const session = this.sessions.get(socket);
    if (!session) {
      this.send(socket, { type: "error", code: "NOT_AUTHENTICATED", text: "Socket is not authenticated" });
      return;
    }

    switch (event.type) {
      case "join_room": {
        const targetRoom = normalizeRoom(event.room);
        if (!validRoom(targetRoom)) {
          this.send(socket, { type: "error", code: "INVALID_ROOM", text: "Invalid room name" });
          return;
        }

        if (targetRoom === session.roomSlug) {
          this.send(socket, {
            type: "room_changed",
            room: session.roomSlug,
            fromRoom: session.roomSlug,
            text: "Already in room",
          });
          return;
        }

        const room = await this.roomsRepository.getOrCreateBySlug(targetRoom);
        await this.roomsRepository.ensureMember(room.id, session.userId);

        const oldRoom = session.roomSlug;
        this.detachFromRoom(socket, oldRoom);
        this.attachToRoom(socket, room.slug);

        session.roomSlug = room.slug;
        session.roomId = room.id;

        this.send(socket, {
          type: "room_changed",
          room: room.slug,
          fromRoom: oldRoom,
          text: `Switched to room ${room.slug}`,
        });

        await this.sendRoomHistory(socket, room.id, room.slug);

        this.broadcastRoom(oldRoom, {
          type: "system",
          room: oldRoom,
          text: `${session.username} left room ${oldRoom}`,
          ts: nowIso(),
        });

        this.broadcastRoom(room.slug, {
          type: "system",
          room: room.slug,
          text: `${session.username} joined room ${room.slug}`,
          ts: nowIso(),
        });

        return;
      }

      case "leave_room": {
        if (session.roomSlug === "lobby") {
          this.send(socket, { type: "error", code: "LEAVE_DEFAULT_FORBIDDEN", text: "Already in lobby" });
          return;
        }

        await this.handleClientEvent(socket, { type: "join_room", room: "lobby" });
        return;
      }

      case "room_chat": {
        const text = event.text.trim();
        if (!text) {
          return;
        }

        const rate = this.canSendMessage(session);
        if (!rate.allowed) {
          this.send(socket, {
            type: "error",
            code: "RATE_LIMITED",
            text: `Too many messages. Retry in ${rate.retryAfterSec.toFixed(1)}s`,
          });
          return;
        }

        const createdAt = new Date();
        const messageId = crypto.randomUUID();
        await this.messagesRepository.saveRoomMessage({
          message_id: messageId,
          room_id: session.roomId,
          room_slug: session.roomSlug,
          sender_id: session.userId,
          sender_name_snapshot: session.username,
          text,
          created_at: createdAt,
        });

        this.broadcastRoom(session.roomSlug, {
          type: "room_chat",
          room: session.roomSlug,
          from: session.username,
          fromUserId: session.userId,
          text,
          ts: createdAt.toISOString(),
        });

        return;
      }

      case "private_chat": {
        const text = event.text.trim();
        const targetName = event.to.trim().toLowerCase();

        if (!targetName || !text) {
          this.send(socket, { type: "error", code: "INVALID_PM", text: "Private chat requires target and text" });
          return;
        }

        const rate = this.canSendMessage(session);
        if (!rate.allowed) {
          this.send(socket, {
            type: "error",
            code: "RATE_LIMITED",
            text: `Too many messages. Retry in ${rate.retryAfterSec.toFixed(1)}s`,
          });
          return;
        }

        const targetUser = await this.usersRepository.findByUsername(targetName);
        if (!targetUser) {
          this.send(socket, { type: "error", code: "USER_NOT_FOUND", text: `User not found: ${targetName}` });
          return;
        }

        const conversationKey = [session.userId, targetUser.id].sort((a, b) => a - b).join(":");
        const createdAt = new Date();
        const messageId = crypto.randomUUID();
        await this.messagesRepository.savePrivateMessage({
          message_id: messageId,
          from_user_id: session.userId,
          from_username_snapshot: session.username,
          to_user_id: targetUser.id,
          to_username_snapshot: targetUser.username,
          conversation_key: conversationKey,
          text,
          created_at: createdAt,
        });

        const payload: ServerEvent = {
          type: "private_chat",
          from: session.username,
          to: targetUser.username,
          text,
          ts: createdAt.toISOString(),
        };

        const targetSockets = this.userSockets.get(targetUser.id);
        if (targetSockets) {
          for (const targetSocket of targetSockets) {
            this.send(targetSocket, payload);
          }
        }

        this.send(socket, payload);
        return;
      }

      case "list_rooms": {
        const rooms = await this.roomsRepository.listRooms();
        this.send(socket, {
          type: "rooms",
          rooms: rooms.map((row) => ({
            slug: row.slug,
            name: row.name,
            memberCount: Number(row.membercount),
          })),
        });
        return;
      }

      case "list_users": {
        const roomSlug = event.room ? normalizeRoom(event.room) : session.roomSlug;
        const room = await this.roomsRepository.getBySlug(roomSlug);
        if (!room) {
          this.send(socket, { type: "error", code: "ROOM_NOT_FOUND", text: `Room not found: ${roomSlug}` });
          return;
        }

        const users = await this.roomsRepository.listUsersByRoom(room.id);
        this.send(socket, {
          type: "users",
          room: room.slug,
          users,
        });
        return;
      }

      case "ping": {
        this.send(socket, { type: "pong", ts: Date.now() });
        return;
      }

      default: {
        const _never: never = event;
        this.send(socket, { type: "error", code: "UNKNOWN_TYPE", text: `Unknown event: ${String(_never)}` });
      }
    }
  }
}

