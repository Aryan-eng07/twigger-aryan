import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createDb, dishes, restaurants, eq, sql } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const EMBED_MODEL = "models/text-embedding-004";
const BATCH_SIZE = 100;

async function batchEmbed(texts: string[]): Promise<number[][]> {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is required in .env to generate pgvector embeddings.");
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/${EMBED_MODEL}:batchEmbedContents?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: EMBED_MODEL,
        content: { parts: [{ text }] },
      })),
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini embedding API error (${res.status}): ${body}`);
  }
  const data = (await res.json()) as {
    embeddings: Array<{ values: number[] }>;
  };
  return data.embeddings.map((e) => e.values);
}

async function run() {
  if (!GEMINI_API_KEY) {
    console.error("[embed] Missing GEMINI_API_KEY in .env. Add it and re-run `pnpm db:embed`.");
    process.exit(1);
  }

  const { db, pool } = createDb();
  try {
    // Ensure pgvector extension and column exist (keeps schema compatible with standard postgres:16-alpine)
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
    await db.execute(sql`ALTER TABLE dishes ADD COLUMN IF NOT EXISTS embedding vector(768)`);

    const unembedded = await db.execute(sql`SELECT id FROM dishes WHERE embedding IS NULL`);
    const targetIds = new Set((unembedded.rows as Array<{ id: string }>).map((r) => r.id));

    const allRows = await db
      .select({
        id: dishes.id,
        name: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        spiceLevel: dishes.spiceLevel,
        pricePaise: dishes.pricePaise,
        allergens: dishes.allergens,
        restaurantName: restaurants.name,
        cuisine: restaurants.cuisine,
        city: restaurants.city,
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id));

    const rows = allRows.filter((r) => targetIds.has(r.id));

    if (rows.length === 0) {
      console.log("[embed] All dishes already have pgvector embeddings.");
      return;
    }

    console.log(`[embed] Embedding ${rows.length} dishes using Gemini ${EMBED_MODEL}...`);

    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const chunk = rows.slice(i, i + BATCH_SIZE);
      // Sanitized text ONLY — never embeds raw_description (prompt-injection safe)
      const texts = chunk.map(
        (r) =>
          `${r.name} | ${r.cuisine} | ${r.restaurantName} | ${r.city} | diet: ${r.vegType}${r.jainFriendly ? " jain_friendly" : ""} | spice: ${r.spiceLevel}/5 | price: ₹${Math.round(r.pricePaise / 100)} | allergens: ${r.allergens.length > 0 ? r.allergens.join(", ") : "none"}`
      );

      const vectors = await batchEmbed(texts);
      for (let j = 0; j < chunk.length; j++) {
        const row = chunk[j]!;
        const vec = vectors[j];
        if (!vec || vec.length !== 768) continue;
        const vecLiteral = `[${vec.join(",")}]`;
        await db.execute(
          sql`UPDATE dishes SET embedding = ${vecLiteral}::vector WHERE id = ${row.id}`
        );
      }

      console.log(`[embed] Indexed ${Math.min(i + BATCH_SIZE, rows.length)}/${rows.length}`);
    }

    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS dishes_embedding_hnsw_idx ON dishes USING hnsw (embedding vector_cosine_ops)`
    );
    console.log("[embed] Done! HNSW cosine index ready.");
  } finally {
    await pool.end();
  }
}

run().catch((err) => {
  console.error("[embed] Failed:", err);
  process.exit(1);
});
