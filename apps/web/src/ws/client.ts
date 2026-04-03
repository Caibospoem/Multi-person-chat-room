import type { ClientEvent, ServerEvent } from "@socket/shared";

export class ChatWsClient {
  private socket: WebSocket | null = null;

  connect(token: string, onEvent: (event: ServerEvent) => void, onClose: () => void): void {
    const wsBase = (import.meta.env.VITE_WS_BASE as string | undefined) ?? "ws://localhost:8080";
    const url = new URL("/ws", wsBase);
    url.searchParams.set("token", token);

    this.socket = new WebSocket(url);

    this.socket.onmessage = (message) => {
      const parsed = JSON.parse(String(message.data)) as ServerEvent;
      onEvent(parsed);
    };

    this.socket.onclose = () => {
      onClose();
    };
  }

  send(event: ClientEvent): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.socket.send(JSON.stringify(event));
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}
