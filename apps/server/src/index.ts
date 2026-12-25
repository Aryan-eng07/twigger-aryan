import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { ZodError } from "zod";
import { createDb } from "@twiggy/db";
import { DomainError } from "@twiggy/contracts";
import { CommerceService } from "./services/commerce.js";
import { OrderStatusPoller } from "./workers/order-poller.js";
import { registerRestRoutes } from "./routes/rest.js";
import { registerMcpRoute } from "./mcp/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const PORT = Number(process.env.PORT ?? "4000");
const HOST = process.env.HOST ?? "0.0.0.0";

async function main() {
  const { db, pool } = createDb();
  const service = new CommerceService(db);
  const poller = new OrderStatusPoller(db);

  const app = Fastify({ logger: true });

  await app.register(cors, {
    origin: process.env.CORS_ORIGIN?.split(",") ?? true,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof DomainError) {
      return reply.status(err.statusCode).send(err.toPayload());
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      });
    }
    app.log.error(err);
    return reply.status(500).send({
      error: {
        code: "VALIDATION_ERROR",
        message: "Internal server error",
      },
    });
  });

  await registerRestRoutes(app, db, service, poller);
  await registerMcpRoute(app, db, service);

  poller.start();

  const shutdown = async () => {
    poller.stop();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await app.listen({ port: PORT, host: HOST });
  console.log(`[server] Twiggy Genie API + MCP listening on http://${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error("[server] Fatal startup error:", err);
  process.exit(1);
});
