import http from "node:http";

import cors from "cors";
import express from "express";

import { env } from "./config/env.js";
import { getMongoDb, closeMongo } from "./db/mongo.js";
import { runMigrations } from "./db/migrate.js";
import { closePostgres, getPostgresPool } from "./db/postgres.js";
import { AuthService } from "./modules/auth/service.js";
import { ChatService } from "./modules/chat/service.js";
import { MessagesRepository } from "./modules/messages/repository.js";
import { RoomsRepository } from "./modules/rooms/repository.js";
import { UsersRepository } from "./modules/users/repository.js";
import { attachGateway } from "./ws/gateway.js";

async function bootstrap(): Promise<void> {
  const app = express();
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(express.json());

  const pool = getPostgresPool();
  await runMigrations();

  const mongoDb = await getMongoDb();

  const usersRepository = new UsersRepository(pool);
  const roomsRepository = new RoomsRepository(pool);
  const messagesRepository = new MessagesRepository(mongoDb);
  await messagesRepository.ensureIndexes();

  const authService = new AuthService(pool, usersRepository);
  const chatService = new ChatService(usersRepository, roomsRepository, messagesRepository);

  app.get("/health", (_req, res) => {
    res.json({ ok: true, now: new Date().toISOString() });
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = req.body as { username?: string; password?: string };
      if (!username || !password) {
        res.status(400).json({ error: "username and password are required" });
        return;
      }

      const result = await authService.loginOrCreate(username, password);
      res.json({
        token: result.token,
        user: {
          id: result.user.id,
          username: result.user.username,
        },
      });
    } catch (error) {
      res.status(401).json({ error: error instanceof Error ? error.message : "login failed" });
    }
  });

  app.get("/api/rooms", async (_req, res) => {
    const rows = await roomsRepository.listRooms();
    res.json(
      rows.map((row) => ({
        slug: row.slug,
        name: row.name,
        memberCount: Number(row.membercount),
      })),
    );
  });

  const server = http.createServer(app);
  attachGateway(server, authService, chatService);

  server.listen(env.SERVER_PORT, env.SERVER_HOST, () => {
    console.log(`server listening on http://${env.SERVER_HOST}:${env.SERVER_PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeMongo();
      await closePostgres();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

bootstrap().catch((error) => {
  console.error("server bootstrap failed", error);
  process.exit(1);
});
