import { WebSocketServer } from "ws";

import { AuthService } from "../modules/auth/service.js";
import { ChatService } from "../modules/chat/service.js";
import { parseClientEvent } from "./protocol.js";

export function attachGateway(
  server: import("http").Server,
  authService: AuthService,
  chatService: ChatService,
): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    path: "/ws",
  });

  wss.on("connection", async (socket, request) => {
    try {
      const host = request.headers.host ?? "localhost";
      const url = new URL(request.url ?? "/ws", `http://${host}`);
      const token = url.searchParams.get("token") ?? "";
      const user = await authService.validateToken(token);

      if (!user) {
        socket.send(
          JSON.stringify({
            type: "error",
            code: "AUTH_FAILED",
            text: "Invalid or expired token",
          }),
        );
        socket.close();
        return;
      }

      await chatService.registerConnection(socket, {
        id: user.id,
        username: user.username,
      });

      socket.on("message", async (data) => {
        try {
          const raw = JSON.parse(String(data));
          const event = parseClientEvent(raw);
          if (!event) {
            socket.send(JSON.stringify({ type: "error", code: "BAD_PACKET", text: "Invalid event" }));
            return;
          }

          await chatService.handleClientEvent(socket, event);
        } catch {
          socket.send(JSON.stringify({ type: "error", code: "BAD_PACKET", text: "Invalid JSON payload" }));
        }
      });

      socket.on("close", () => {
        chatService.unregisterConnection(socket);
      });

      socket.on("error", () => {
        chatService.unregisterConnection(socket);
      });
    } catch {
      socket.close();
    }
  });

  return wss;
}
