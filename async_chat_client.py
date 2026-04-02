import asyncio
import json
import struct
import time

HOST = "127.0.0.1"
PORT = 8888
ENCODING = "utf-8"
HEADER_LEN = 4
MAX_PACKET_SIZE = 64 * 1024
HEARTBEAT_INTERVAL = 5
SERVER_TIMEOUT = 20


async def send_packet(writer: asyncio.StreamWriter, obj: dict) -> None:
    body = json.dumps(obj, ensure_ascii=False).encode(ENCODING)
    header = struct.pack("!I", len(body))
    writer.write(header + body)
    await writer.drain()


async def recv_exact(reader: asyncio.StreamReader, n: int) -> bytes:
    return await reader.readexactly(n)


async def recv_packet(reader: asyncio.StreamReader) -> dict:
    header = await recv_exact(reader, HEADER_LEN)
    body_len = struct.unpack("!I", header)[0]

    if body_len > MAX_PACKET_SIZE:
        raise ValueError(f"Packet too large: {body_len} bytes")

    body = await recv_exact(reader, body_len)
    return json.loads(body.decode(ENCODING))


def print_help() -> None:
    print(
        "\nCommands:\n"
        "  /join <room>        join or create room\n"
        "  /leave              leave current room to lobby\n"
        "  /rooms              list active rooms\n"
        "  /users [room]       list room users\n"
        "  /w <name> <text>    private message\n"
        "  /help               show help\n"
        "  /quit               exit\n"
    )


class AsyncChatClient:
    def __init__(self, host: str, port: int, name: str):
        self.host = host
        self.port = port
        self.name = name
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None
        self.running = False
        self.current_room = "lobby"
        self.last_server_response = time.time()

    async def connect(self) -> None:
        self.reader, self.writer = await asyncio.open_connection(self.host, self.port)
        await send_packet(self.writer, {"type": "login", "name": self.name})

        first = await recv_packet(self.reader)
        if first.get("type") == "error":
            raise RuntimeError(first.get("text", "login failed"))
        if first.get("type") != "login_ok":
            raise RuntimeError(f"unexpected login response: {first}")

        self.current_room = first.get("room", "lobby")
        self.last_server_response = time.time()
        self.running = True

        print(f"[SYSTEM] {first.get('text', 'connected')}")
        users = first.get("users", [])
        if users:
            print(f"[SYSTEM] online in ({self.current_room}): {', '.join(users)}")
        print_help()

    async def recv_loop(self) -> None:
        try:
            while self.running and self.reader is not None:
                packet = await recv_packet(self.reader)
                self.last_server_response = time.time()
                msg_type = packet.get("type")

                if msg_type == "room_chat":
                    sender = packet.get("from", "unknown")
                    room = packet.get("room", self.current_room)
                    text = packet.get("text", "")
                    ts = packet.get("ts", "--:--:--")
                    print(f"\n[{ts}] ({room}) {sender}: {text}")

                elif msg_type == "private_chat":
                    sender = packet.get("from", "unknown")
                    target = packet.get("to", "unknown")
                    text = packet.get("text", "")
                    ts = packet.get("ts", "--:--:--")
                    if sender == self.name:
                        print(f"\n[{ts}] [PM -> {target}] {text}")
                    else:
                        print(f"\n[{ts}] [PM {sender} -> you] {text}")

                elif msg_type == "room_changed":
                    from_room = packet.get("from_room", self.current_room)
                    self.current_room = packet.get("room", self.current_room)
                    text = packet.get("text", "")
                    print(f"\n[SYSTEM] {text} ({from_room} -> {self.current_room})")

                elif msg_type == "rooms":
                    rooms = packet.get("rooms", [])
                    if not rooms:
                        print("\n[SYSTEM] no active rooms")
                    else:
                        joined = ", ".join(f"{item['name']}({item['count']})" for item in rooms)
                        print(f"\n[SYSTEM] rooms: {joined}")

                elif msg_type == "users":
                    room = packet.get("room", self.current_room)
                    users = packet.get("users", [])
                    print(f"\n[SYSTEM] users in {room} ({len(users)}): {', '.join(users) if users else '-'}")

                elif msg_type == "room_history":
                    room = packet.get("room", self.current_room)
                    messages = packet.get("messages", [])
                    limit = packet.get("limit", len(messages))
                    print(f"\n[SYSTEM] replay {len(messages)} / {limit} messages from room {room}")
                    for message in messages:
                        print(
                            f"[HISTORY][{message.get('ts', '--:--:--')}] "
                            f"{message.get('from', 'unknown')}: {message.get('text', '')}"
                        )

                elif msg_type == "system":
                    room = packet.get("room", "")
                    text = packet.get("text", "")
                    if room:
                        print(f"\n[SYSTEM][{room}] {text}")
                    else:
                        print(f"\n[SYSTEM] {text}")

                elif msg_type == "error":
                    print(f"\n[ERROR][{packet.get('code', 'UNKNOWN')}] {packet.get('text', '')}")

                elif msg_type == "heartbeat_ack":
                    pass

                else:
                    print(f"\n[UNKNOWN] {packet}")

        except Exception as exc:
            if self.running:
                print(f"\n[SYSTEM] disconnected from server: {exc}")
        finally:
            await self.stop()

    async def heartbeat_loop(self) -> None:
        try:
            while self.running and self.writer is not None:
                await asyncio.sleep(HEARTBEAT_INTERVAL)
                if not self.running:
                    break
                await send_packet(self.writer, {"type": "heartbeat", "ts": time.time()})
        except Exception as exc:
            if self.running:
                print(f"\n[SYSTEM] heartbeat send failed: {exc}")
            await self.stop()

    async def watchdog_loop(self) -> None:
        while self.running:
            await asyncio.sleep(2)
            if time.time() - self.last_server_response > SERVER_TIMEOUT:
                print("\n[SYSTEM] server timeout, connection may be lost")
                await self.stop()
                break

    async def input_loop(self) -> None:
        try:
            while self.running and self.writer is not None:
                text = await asyncio.to_thread(input)
                if not self.running:
                    break

                text = text.strip()
                if not text:
                    continue

                if text.startswith("/"):
                    await self.handle_command(text)
                    continue

                await send_packet(self.writer, {"type": "room_chat", "text": text})

        except (EOFError, KeyboardInterrupt):
            print("\n[SYSTEM] exiting...")
        finally:
            await self.stop()

    async def handle_command(self, text: str) -> None:
        if self.writer is None:
            return

        cmdline = text[1:].strip()
        if not cmdline:
            return

        parts = cmdline.split(" ", 1)
        cmd = parts[0].lower()
        arg = parts[1].strip() if len(parts) > 1 else ""

        if cmd == "quit":
            try:
                await send_packet(self.writer, {"type": "quit"})
            except Exception:
                pass
            self.running = False
            return

        if cmd == "help":
            print_help()
            return

        if cmd == "join":
            if not arg:
                print("[SYSTEM] usage: /join <room>")
                return
            await send_packet(self.writer, {"type": "join_room", "room": arg})
            return

        if cmd == "leave":
            await send_packet(self.writer, {"type": "leave_room"})
            return

        if cmd == "rooms":
            await send_packet(self.writer, {"type": "list_rooms"})
            return

        if cmd == "users":
            packet = {"type": "list_users"}
            if arg:
                packet["room"] = arg
            await send_packet(self.writer, packet)
            return

        if cmd in ("w", "pm", "msg"):
            target_and_text = arg.split(" ", 1)
            if len(target_and_text) != 2:
                print("[SYSTEM] usage: /w <name> <text>")
                return
            to, message = target_and_text[0].strip(), target_and_text[1].strip()
            if not to or not message:
                print("[SYSTEM] usage: /w <name> <text>")
                return
            await send_packet(
                self.writer,
                {"type": "private_chat", "to": to, "text": message},
            )
            return

        print(f"[SYSTEM] unknown command: /{cmd}, use /help")

    async def stop(self) -> None:
        if not self.running:
            if self.writer is not None:
                try:
                    self.writer.close()
                    await self.writer.wait_closed()
                except Exception:
                    pass
            return

        self.running = False
        if self.writer is not None:
            try:
                self.writer.close()
                await self.writer.wait_closed()
            except Exception:
                pass


async def main() -> None:
    name = input("Username: ").strip()
    if not name:
        print("Username is required")
        return

    client = AsyncChatClient(HOST, PORT, name)
    try:
        await client.connect()
    except Exception as exc:
        print(f"[SYSTEM] connect failed: {exc}")
        return

    tasks = [
        asyncio.create_task(client.recv_loop()),
        asyncio.create_task(client.heartbeat_loop()),
        asyncio.create_task(client.watchdog_loop()),
        asyncio.create_task(client.input_loop()),
    ]

    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)

    for task in pending:
        task.cancel()
    for task in pending:
        try:
            await task
        except asyncio.CancelledError:
            pass

    for task in done:
        try:
            task.result()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nClient exited")
