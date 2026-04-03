# Socket Learning Monorepo

This repository is scaffolded for a mixed persistence chat system:

- PostgreSQL stores structured domain data (users, rooms, memberships, sessions)
- MongoDB stores chat message history (room/private)
- Server: TypeScript + HTTP + WebSocket
- Web UI: React + TypeScript (.tsx)

## Layout

- `apps/server`: backend API + WebSocket gateway
- `apps/web`: web chat UI
- `packages/shared`: shared protocol/types
- `infra`: local infrastructure (Postgres/Mongo)

## Quick Start

1. Copy `.env.example` to `.env`
2. Start databases:
   - `docker compose -f infra/docker-compose.yml up -d`
3. Install dependencies:
   - `npm install`
4. Run migrations:
   - `npm run db:migrate`
5. Start both apps:
   - `npm run dev`
