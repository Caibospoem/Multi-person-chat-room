import { Db, MongoClient } from "mongodb";

import { env } from "../config/env.js";

let client: MongoClient | null = null;
let db: Db | null = null;

export async function getMongoDb(): Promise<Db> {
  if (db) {
    return db;
  }

  client = new MongoClient(env.MONGO_URL);
  await client.connect();
  db = client.db(env.MONGO_DB_NAME);
  return db;
}

export async function closeMongo(): Promise<void> {
  if (!client) {
    return;
  }

  await client.close();
  client = null;
  db = null;
}
