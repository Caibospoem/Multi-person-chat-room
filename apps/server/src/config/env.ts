import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const schema = z.object({
  SERVER_HOST: z.string().default("0.0.0.0"),
  SERVER_PORT: z.coerce.number().int().positive().default(8080),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  POSTGRES_URL: z.string().min(1),
  MONGO_URL: z.string().min(1),
  MONGO_DB_NAME: z.string().default("chat_app"),
  ROOM_HISTORY_LIMIT: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().positive().default(5),
  RATE_LIMIT_MAX_MESSAGES: z.coerce.number().int().positive().default(8),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24 * 7),
});

export const env = schema.parse(process.env);
