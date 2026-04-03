export type ClientEvent =
  | { type: "join_room"; room: string }
  | { type: "leave_room" }
  | { type: "room_chat"; text: string }
  | { type: "private_chat"; to: string; text: string }
  | { type: "list_rooms" }
  | { type: "list_users"; room?: string }
  | { type: "ping" };

export type RoomMessage = {
  id: string;
  room: string;
  from: string;
  fromUserId: number;
  text: string;
  ts: string;
};

export type ServerEvent =
  | { type: "auth_ok"; user: { id: number; username: string }; room: string; text: string }
  | { type: "room_changed"; room: string; fromRoom: string; text: string }
  | { type: "room_history"; room: string; limit: number; messages: RoomMessage[] }
  | { type: "room_chat"; room: string; from: string; fromUserId: number; text: string; ts: string }
  | { type: "private_chat"; from: string; to: string; text: string; ts: string }
  | { type: "rooms"; rooms: Array<{ slug: string; name: string; memberCount: number }> }
  | { type: "users"; room: string; users: Array<{ id: number; username: string }> }
  | { type: "system"; room?: string; text: string; ts: string }
  | { type: "error"; code: string; text: string }
  | { type: "pong"; ts: number };
