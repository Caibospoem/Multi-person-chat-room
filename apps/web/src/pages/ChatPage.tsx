import { useEffect, useMemo, useRef, useState } from "react";

import type { ServerEvent } from "@socket/shared";

import { Composer } from "../components/Composer";
import { MessageList } from "../components/MessageList";
import { RoomList } from "../components/RoomList";
import { UserList } from "../components/UserList";
import { ChatWsClient } from "../ws/client";

type Props = {
  token: string;
  user: {
    id: number;
    username: string;
  };
  onLogout: () => void;
};

type ChatLine = {
  id: string;
  text: string;
  ts: string;
  meta: string;
};

export function ChatPage({ token, user, onLogout }: Props) {
  const wsRef = useRef<ChatWsClient | null>(null);
  const [connected, setConnected] = useState(false);
  const [currentRoom, setCurrentRoom] = useState("lobby");
  const [rooms, setRooms] = useState<Array<{ slug: string; name: string; memberCount: number }>>([]);
  const [users, setUsers] = useState<Array<{ id: number; username: string }>>([]);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const client = new ChatWsClient();
    wsRef.current = client;

    client.connect(
      token,
      (event) => {
        setError("");
        onServerEvent(event);
      },
      () => {
        setConnected(false);
      },
    );

    return () => {
      client.close();
      wsRef.current = null;
    };
  }, [token]);

  function appendLine(line: ChatLine): void {
    setLines((prev) => [...prev.slice(-199), line]);
  }

  function onServerEvent(event: ServerEvent): void {
    switch (event.type) {
      case "auth_ok":
        setConnected(true);
        setCurrentRoom(event.room);
        appendLine({
          id: crypto.randomUUID(),
          text: event.text,
          ts: new Date().toISOString(),
          meta: "SYSTEM",
        });
        wsRef.current?.send({ type: "list_rooms" });
        wsRef.current?.send({ type: "list_users" });
        return;

      case "room_changed":
        setCurrentRoom(event.room);
        appendLine({ id: crypto.randomUUID(), text: event.text, ts: new Date().toISOString(), meta: "SYSTEM" });
        wsRef.current?.send({ type: "list_users" });
        wsRef.current?.send({ type: "list_rooms" });
        return;

      case "room_history":
        setLines(
          event.messages.map((message) => ({
            id: message.id,
            text: message.text,
            ts: message.ts,
            meta: `[${message.room}] ${message.from}`,
          })),
        );
        return;

      case "room_chat":
        appendLine({ id: crypto.randomUUID(), text: event.text, ts: event.ts, meta: `[${event.room}] ${event.from}` });
        return;

      case "private_chat":
        appendLine({ id: crypto.randomUUID(), text: event.text, ts: event.ts, meta: `[PM] ${event.from} -> ${event.to}` });
        return;

      case "rooms":
        setRooms(event.rooms);
        return;

      case "users":
        setUsers(event.users);
        return;

      case "system":
        appendLine({ id: crypto.randomUUID(), text: event.text, ts: event.ts, meta: "SYSTEM" });
        return;

      case "error":
        setError(`${event.code}: ${event.text}`);
        return;

      case "pong":
        return;

      default:
        return;
    }
  }

  const status = useMemo(() => (connected ? "Connected" : "Disconnected"), [connected]);

  return (
    <main className="chat-page">
      <header className="topbar">
        <div>
          <strong>{user.username}</strong> | {status} | room <strong>{currentRoom}</strong>
        </div>
        <div className="topbar-actions">
          <button onClick={() => wsRef.current?.send({ type: "list_rooms" })}>Refresh Rooms</button>
          <button onClick={() => wsRef.current?.send({ type: "list_users" })}>Refresh Users</button>
          <button onClick={onLogout}>Logout</button>
        </div>
      </header>

      {error ? <p className="error">{error}</p> : null}

      <div className="layout">
        <RoomList currentRoom={currentRoom} rooms={rooms} onJoinRoom={(room) => wsRef.current?.send({ type: "join_room", room })} />
        <MessageList lines={lines} />
        <UserList users={users} />
      </div>

      <Composer
        onSendRoom={(text) => wsRef.current?.send({ type: "room_chat", text })}
        onSendPrivate={(to, text) => wsRef.current?.send({ type: "private_chat", to, text })}
      />
    </main>
  );
}

