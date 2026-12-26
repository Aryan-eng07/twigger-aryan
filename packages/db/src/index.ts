import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

const { Pool } = pg;

export * from "./schema.js";
export { eq, and, or, ilike, gte, lte, inArray, sql, desc, asc, isNull, isNotNull } from "drizzle-orm";

export type TwiggyDb = ReturnType<typeof createDb>["db"];

export function createDb(connectionString?: string) {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required to initialize PostgreSQL connection");
  }
  const needsSsl = url.includes("sslmode=require") || url.includes("aivencloud.com");
  const cleanUrl = needsSsl
    ? url.replace(/([?&])sslmode=[^&]+(&|$)/, (_, p1, p2) => (p2 ? p1 : ""))
    : url;
  const pool = new Pool({
    connectionString: cleanUrl,
    max: 15,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}
