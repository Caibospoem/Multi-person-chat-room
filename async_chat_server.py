import asyncio
import json
import re
import struct
import time
from collections import deque
from dataclasses import dataclass, field

HOST = "0.0.0.0"
PORT = 8888
ENCODING = "utf-8"
HEADER_LEN = 4
MAX_PACKET_SIZE = 64 * 1024
MAX_TEXT_LEN = 500
HEARTBEAT_TIMEOUT = 20
HEARTBEAT_CHECK_INTERVAL = 2
DEFAULT_ROOM = "lobby"
ROOM_HISTORY_LIMIT = 20
RATE_LIMIT_WINDOW_SECONDS = 5
RATE_LIMIT_MAX_MESSAGES = 8
NAME_PATTERN = re.compile(r"^[A-Za-z0-9_-]{2,20}$")
ROOM_PATTERN = re.compile(r"^[a-z0-9_-]{2,24}$")


@dataclass
class ClientSession:
    reader: asyncio.StreamReader
    writer: asyncio.StreamWriter
    addr: tuple | None
    name: str = ""
    room: str = DEFAULT_ROOM
    last_heartbeat: float = field(default_factory=time.time)
    closed: bool = False
    message_timestamps: deque[float] = field(default_factory=deque)


clients: dict[asyncio.StreamWriter, ClientSession] = {}
name_index: dict[str, asyncio.StreamWriter] = {}
rooms: dict[str, set[asyncio.StreamWriter]] = {DEFAULT_ROOM: set()}
room_history: dict[str, deque[dict]] = {DEFAULT_ROOM: deque(maxlen=ROOM_HISTORY_LIMIT)}
clients_lock = asyncio.Lock()


def now_hms() -> str:
    return time.strftime("%H:%M:%S")


def normalize_name(name: str) -> str:
    return name.strip()


def normalize_room(room: str) -> str:
    return room.strip().lower()


def is_valid_name(name: str) -> bool:
    return bool(NAME_PATTERN.fullmatch(name))


def is_valid_room(room: str) -> bool:
    return bool(ROOM_PATTERN.fullmatch(room))


def check_rate_limit(session: ClientSession) -> tuple[bool, float]:
    now = time.monotonic()
    queue = session.message_timestamps
    window_start = now - RATE_LIMIT_WINDOW_SECONDS

    while queue and queue[0] < window_start:
        queue.popleft()

    if len(queue) >= RATE_LIMIT_MAX_MESSAGES:
        retry_after = max(0.0, RATE_LIMIT_WINDOW_SECONDS - (now - queue[0]))
        return False, retry_after

    queue.append(now)
    return True, 0.0


async def send_room_history(writer: asyncio.StreamWriter, room_name: str) -> None:
    async with clients_lock:
        messages = list(room_history.get(room_name, ()))

    await send_packet(
        writer,
        {
            "type": "room_history",
            "room": room_name,
            "limit": ROOM_HISTORY_LIMIT,
            "messages": messages,
            "ts": now_hms(),
        },
    )


async def append_room_history(room_name: str, message: dict) -> None:
    async with clients_lock:
        history = room_history.setdefault(room_name, deque(maxlen=ROOM_HISTORY_LIMIT))
        history.append(message)


async def send_packet(writer: asyncio.StreamWriter, obj: dict) -> None:
    body = json.dumps(obj, ensure_ascii=False).encode(ENCODING)
    header = struct.pack("!I", len(body))
    writer.write(header + body)
    await writer.drain()


async def send_error(writer: asyncio.StreamWriter, code: str, text: str) -> None:
    await send_packet(writer, {"type": "error", "code": code, "text": text})


async def recv_exact(reader: asyncio.StreamReader, n: int) -> bytes:
    return await reader.readexactly(n)


async def recv_packet(reader: asyncio.StreamReader) -> dict:
    header = await recv_exact(reader, HEADER_LEN)
    body_len = struct.unpack("!I", header)[0]

    if body_len > MAX_PACKET_SIZE:
        raise ValueError(f"Packet too large: {body_len} bytes")

    body = await recv_exact(reader, body_len)
    return json.loads(body.decode(ENCODING))


async def snapshot_room_writers(
    room_name: str, exclude_writer: asyncio.StreamWriter | None = None
) -> list[asyncio.StreamWriter]:
    async with clients_lock:
        return [
            writer
            for writer in rooms.get(room_name, set())
            if writer in clients and writer != exclude_writer and not clients[writer].closed
        ]


async def broadcast_writers(writers: list[asyncio.StreamWriter], obj: dict) -> None:
    dead = []
    for writer in writers:
        try:
            await send_packet(writer, obj)
        except Exception:
            dead.append(writer)

    for writer in dead:
        await remove_client(writer, announce=True, reason="network_error")


async def broadcast_room(
    room_name: str, obj: dict, exclude_writer: asyncio.StreamWriter | None = None
) -> None:
    writers = await snapshot_room_writers(room_name, exclude_writer=exclude_writer)
    await broadcast_writers(writers, obj)


async def remove_client(
    writer: asyncio.StreamWriter, announce: bool = True, reason: str = "disconnect"
) -> None:
    session_missing = False
    session_already_closed = False
    peers: list[asyncio.StreamWriter] = []
    username = ""
    room_name = DEFAULT_ROOM

    async with clients_lock:
        session = clients.pop(writer, None)
        if not session:
            session_missing = True

        elif session.closed:
            session_already_closed = True

        else:
            session.closed = True
            room_name = session.room
            username = session.name

            if username:
                name_index.pop(username.lower(), None)

            if room_name in rooms:
                rooms[room_name].discard(writer)
                if not rooms[room_name] and room_name != DEFAULT_ROOM:
                    del rooms[room_name]
                    room_history.pop(room_name, None)

            peers = [
                w
                for w in rooms.get(room_name, set())
                if w in clients and not clients[w].closed
            ]

    if session_missing:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass
        return

    if session_already_closed:
        return

    try:
        writer.close()
        await writer.wait_closed()
    except Exception:
        pass

    if username:
        print(f"[{now_hms()}] {username} disconnected ({reason})")

    if announce and username and peers:
        await broadcast_writers(
            peers,
            {
                "type": "system",
                "room": room_name,
                "text": f"{username} left room {room_name}",
                "ts": now_hms(),
            },
        )


async def login_client(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter
) -> ClientSession | None:
    first = await recv_packet(reader)
    if first.get("type") != "login":
        await send_error(writer, "BAD_FIRST_PACKET", "First packet must be login")
        return None

    name = normalize_name(str(first.get("name", "")))
    if not is_valid_name(name):
        await send_error(
            writer,
            "INVALID_NAME",
            "Invalid username. Use [A-Za-z0-9_-], length 2-20.",
        )
        return None

    addr = writer.get_extra_info("peername")
    session = ClientSession(reader=reader, writer=writer, addr=addr, name=name)
    duplicated = False
    room_users: list[str] = []

    async with clients_lock:
        key = name.lower()
        if key in name_index:
            duplicated = True
        else:
            clients[writer] = session
            name_index[key] = writer
            rooms.setdefault(DEFAULT_ROOM, set()).add(writer)
            room_history.setdefault(DEFAULT_ROOM, deque(maxlen=ROOM_HISTORY_LIMIT))

            room_users = sorted(
                clients[w].name for w in rooms.get(DEFAULT_ROOM, set()) if w in clients
            )

    if duplicated:
        await send_error(writer, "DUPLICATE_NAME", "Username already exists")
        return None

    print(f"[{now_hms()}] {name} connected: {addr}")

    await send_packet(
        writer,
        {
            "type": "login_ok",
            "name": name,
            "room": DEFAULT_ROOM,
            "users": room_users,
            "text": "Login ok. Use /help to list commands.",
            "ts": now_hms(),
        },
    )
    await send_room_history(writer, DEFAULT_ROOM)

    await broadcast_room(
        DEFAULT_ROOM,
        {
            "type": "system",
            "room": DEFAULT_ROOM,
            "text": f"{name} joined room {DEFAULT_ROOM}",
            "ts": now_hms(),
        },
        exclude_writer=writer,
    )
    return session


async def switch_room(
    writer: asyncio.StreamWriter, target_room: str
) -> tuple[str, str, str, list[asyncio.StreamWriter], list[asyncio.StreamWriter]] | None:
    async with clients_lock:
        session = clients.get(writer)
        if not session or session.closed:
            return None

        old_room = session.room
        if old_room == target_room:
            return (session.name, old_room, target_room, [], [])

        rooms.setdefault(target_room, set()).add(writer)
        room_history.setdefault(target_room, deque(maxlen=ROOM_HISTORY_LIMIT))
        if old_room in rooms:
            rooms[old_room].discard(writer)
            if not rooms[old_room] and old_room != DEFAULT_ROOM:
                del rooms[old_room]
                room_history.pop(old_room, None)

        session.room = target_room
        username = session.name

        old_peers = [
            w
            for w in rooms.get(old_room, set())
            if w in clients and not clients[w].closed
        ]
        new_peers = [
            w
            for w in rooms.get(target_room, set())
            if w in clients and not clients[w].closed and w != writer
        ]
        return (username, old_room, target_room, old_peers, new_peers)


async def handle_join_room(writer: asyncio.StreamWriter, raw_room: str) -> None:
    room = normalize_room(raw_room)
    if not is_valid_room(room):
        await send_error(
            writer,
            "INVALID_ROOM",
            "Invalid room name. Use [a-z0-9_-], length 2-24.",
        )
        return

    changed = await switch_room(writer, room)
    if not changed:
        return

    username, old_room, new_room, old_peers, new_peers = changed
    if old_room == new_room:
        await send_packet(
            writer,
            {
                "type": "room_changed",
                "room": new_room,
                "from_room": old_room,
                "text": f"Already in room {new_room}",
                "ts": now_hms(),
            },
        )
        return

    await send_packet(
        writer,
        {
            "type": "room_changed",
            "room": new_room,
            "from_room": old_room,
            "text": f"Switched to room {new_room}",
            "ts": now_hms(),
        },
    )
    await send_room_history(writer, new_room)

    if old_peers:
        await broadcast_writers(
            old_peers,
            {
                "type": "system",
                "room": old_room,
                "text": f"{username} left room {old_room}",
                "ts": now_hms(),
            },
        )

    if new_peers:
        await broadcast_writers(
            new_peers,
            {
                "type": "system",
                "room": new_room,
                "text": f"{username} joined room {new_room}",
                "ts": now_hms(),
            },
        )


async def handle_leave_room(writer: asyncio.StreamWriter) -> None:
    async with clients_lock:
        session = clients.get(writer)
        if not session:
            return
        current = session.room

    if current == DEFAULT_ROOM:
        await send_error(writer, "LEAVE_DEFAULT_FORBIDDEN", "You are already in the default room")
        return

    await handle_join_room(writer, DEFAULT_ROOM)


async def handle_list_rooms(writer: asyncio.StreamWriter) -> None:
    async with clients_lock:
        room_list = [
            {"name": name, "count": len(member_set)}
            for name, member_set in rooms.items()
            if member_set
        ]
    room_list.sort(key=lambda item: (item["name"] != DEFAULT_ROOM, item["name"]))
    await send_packet(writer, {"type": "rooms", "rooms": room_list, "ts": now_hms()})


async def handle_list_users(writer: asyncio.StreamWriter, raw_room: str | None) -> None:
    room = None
    if raw_room is not None:
        room = normalize_room(raw_room)
        if not is_valid_room(room):
            await send_error(writer, "INVALID_ROOM", "Invalid room name")
            return

    async with clients_lock:
        session = clients.get(writer)
        if not session:
            return

        if room is None:
            room = session.room

        users = sorted(
            clients[w].name for w in rooms.get(room, set()) if w in clients and not clients[w].closed
        )
        room_exists = room in rooms

    if raw_room is not None and not room_exists:
        await send_error(writer, "ROOM_NOT_FOUND", f"Room not found: {room}")
        return

    await send_packet(writer, {"type": "users", "room": room, "users": users, "ts": now_hms()})


async def handle_room_chat(writer: asyncio.StreamWriter, raw_text: str) -> None:
    text = str(raw_text).strip()
    if not text:
        return
    if len(text) > MAX_TEXT_LEN:
        await send_error(writer, "TEXT_TOO_LONG", f"Text too long. Max {MAX_TEXT_LEN} chars")
        return

    async with clients_lock:
        session = clients.get(writer)
        if not session:
            return
        room = session.room
        username = session.name
        allowed, retry_after = check_rate_limit(session)

    if not allowed:
        await send_error(
            writer,
            "RATE_LIMITED",
            (
                f"Too many messages. Limit: {RATE_LIMIT_MAX_MESSAGES}/"
                f"{RATE_LIMIT_WINDOW_SECONDS}s. Retry in {retry_after:.1f}s"
            ),
        )
        return

    packet = {
        "type": "room_chat",
        "room": room,
        "from": username,
        "text": text,
        "ts": now_hms(),
    }

    await append_room_history(room, packet)

    await broadcast_room(room, packet)


async def handle_private_chat(
    writer: asyncio.StreamWriter, raw_to: str, raw_text: str
) -> None:
    text = str(raw_text).strip()
    target_name = normalize_name(str(raw_to))

    if not target_name:
        await send_error(writer, "MISSING_TARGET", "Private message target is required")
        return
    if not text:
        await send_error(writer, "EMPTY_TEXT", "Private message text is required")
        return
    if len(text) > MAX_TEXT_LEN:
        await send_error(writer, "TEXT_TOO_LONG", f"Text too long. Max {MAX_TEXT_LEN} chars")
        return

    target_display = target_name
    async with clients_lock:
        sender = clients.get(writer)
        if not sender:
            return
        target_writer = name_index.get(target_name.lower())
        if target_writer is not None and target_writer in clients:
            target_display = clients[target_writer].name
        allowed, retry_after = check_rate_limit(sender)

    if not allowed:
        await send_error(
            writer,
            "RATE_LIMITED",
            (
                f"Too many messages. Limit: {RATE_LIMIT_MAX_MESSAGES}/"
                f"{RATE_LIMIT_WINDOW_SECONDS}s. Retry in {retry_after:.1f}s"
            ),
        )
        return

    if target_writer is None:
        await send_error(writer, "USER_NOT_FOUND", f"User not found: {target_name}")
        return

    ts = now_hms()
    payload = {
        "type": "private_chat",
        "from": sender.name,
        "to": target_display,
        "text": text,
        "ts": ts,
    }

    try:
        await send_packet(target_writer, payload)
    except Exception:
        await remove_client(target_writer, announce=True, reason="network_error")
        await send_error(writer, "USER_OFFLINE", f"User offline: {target_display}")
        return

    if target_writer is not writer:
        try:
            await send_packet(writer, payload)
        except Exception:
            await remove_client(writer, announce=False, reason="network_error")


async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    session = None
    try:
        session = await login_client(reader, writer)
        if session is None:
            return

        while True:
            packet = await recv_packet(reader)
            session.last_heartbeat = time.time()
            msg_type = packet.get("type")

            if msg_type == "heartbeat":
                await send_packet(writer, {"type": "heartbeat_ack", "ts": time.time()})

            elif msg_type in ("room_chat", "chat"):
                await handle_room_chat(writer, packet.get("text", ""))

            elif msg_type == "private_chat":
                await handle_private_chat(
                    writer,
                    packet.get("to", ""),
                    packet.get("text", ""),
                )

            elif msg_type == "join_room":
                await handle_join_room(writer, str(packet.get("room", "")))

            elif msg_type == "leave_room":
                await handle_leave_room(writer)

            elif msg_type == "list_rooms":
                await handle_list_rooms(writer)

            elif msg_type == "list_users":
                room = packet.get("room")
                await handle_list_users(writer, None if room is None else str(room))

            elif msg_type == "quit":
                break

            else:
                await send_error(writer, "UNKNOWN_TYPE", f"Unknown message type: {msg_type}")

    except asyncio.IncompleteReadError:
        pass
    except ConnectionResetError:
        pass
    except Exception as exc:
        peer = writer.get_extra_info("peername")
        print(f"[{now_hms()}] Client handler error {peer}: {exc}")
    finally:
        await remove_client(writer, announce=True, reason="disconnect")


async def heartbeat_monitor() -> None:
    while True:
        await asyncio.sleep(HEARTBEAT_CHECK_INTERVAL)
        now = time.time()
        async with clients_lock:
            stale = [
                writer
                for writer, session in clients.items()
                if not session.closed and now - session.last_heartbeat > HEARTBEAT_TIMEOUT
            ]

        for writer in stale:
            async with clients_lock:
                session = clients.get(writer)
                username = session.name if session else str(writer)
            print(f"[{now_hms()}] {username} heartbeat timeout, disconnecting")
            await remove_client(writer, announce=True, reason="heartbeat_timeout")


async def main() -> None:
    server = await asyncio.start_server(handle_client, HOST, PORT)
    addr_info = ", ".join(str(sock.getsockname()) for sock in server.sockets or [])
    print(f"Chat server started at: {addr_info}")
    print("Commands: /join /leave /rooms /users /w /quit")

    monitor_task = asyncio.create_task(heartbeat_monitor())

    try:
        async with server:
            await server.serve_forever()
    finally:
        monitor_task.cancel()
        try:
            await monitor_task
        except asyncio.CancelledError:
            pass

        async with clients_lock:
            open_writers = list(clients.keys())

        for writer in open_writers:
            await remove_client(writer, announce=False, reason="server_shutdown")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped")
