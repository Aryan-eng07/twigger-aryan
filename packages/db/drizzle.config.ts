import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";

dotenv.config({ path: "../../.env" });
dotenv.config();

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/twiggy_genie";

export default defineConfig({
  schema: "./src/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: dbUrl,
    ...(dbUrl.includes("sslmode=require") || dbUrl.includes("aivencloud.com")
      ? { ssl: { rejectUnauthorized: false } }
      : {}),
  },
});
