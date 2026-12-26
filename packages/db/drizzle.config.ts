import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";

dotenv.config({ path: "../../.env" });
dotenv.config();

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/twiggy_genie";
const needsSsl = dbUrl.includes("sslmode=require") || dbUrl.includes("aivencloud.com");
const parsed = new URL(dbUrl);

export default defineConfig({
  schema: "./src/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 5432,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, "") || "postgres",
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : { ssl: false }),
  },
});
