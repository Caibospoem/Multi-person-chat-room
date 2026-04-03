import type { ClientEvent } from "@socket/shared";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseClientEvent(raw: unknown): ClientEvent | null {
  if (!isObject(raw)) {
    return null;
  }

  const type = str(raw.type);

  switch (type) {
    case "join_room":
      return { type, room: str(raw.room) };
    case "leave_room":
      return { type };
    case "room_chat":
      return { type, text: str(raw.text) };
    case "private_chat":
      return { type, to: str(raw.to), text: str(raw.text) };
    case "list_rooms":
      return { type };
    case "list_users": {
      const room = str(raw.room);
      return room ? { type, room } : { type };
    }
    case "ping":
      return { type };
    default:
      return null;
  }
}
