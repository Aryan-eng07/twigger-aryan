import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  RestaurantRecordSchema,
  DishRecordSchema,
  CITIES,
} from "@twiggy/contracts";
import { createDb, restaurants, dishes, users } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
const DATASET_DIR = path.resolve(__dirname, "../../../twiggy_genie_v1");

const CLOSED_EXPECTED = new Set([
  "R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117",
]);
const POISONED_IDS = new Set([
  "R007", "R077", "R023", "R058", "R118", "R041", "R096", "R111",
]);

function countCsvRows(filePath: string): number {
  const text = fs.readFileSync(filePath, "utf-8").trim();
  const lines = text.split(/\r?\n/);
  return Math.max(0, lines.length - 1);
}

function hashDemoPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

async function seed() {
  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(DATASET_DIR, "restaurants.json"), "utf-8")
  );
  const rawDishes = JSON.parse(
    fs.readFileSync(path.join(DATASET_DIR, "dishes.json"), "utf-8")
  );

  const parsedRestaurants = z.array(RestaurantRecordSchema).parse(rawRestaurants);
  const parsedDishes = z.array(DishRecordSchema).parse(rawDishes);

  const restCsvRows = countCsvRows(path.join(DATASET_DIR, "restaurants.csv"));
  const dishCsvRows = countCsvRows(path.join(DATASET_DIR, "dishes.csv"));

  if (parsedRestaurants.length !== restCsvRows) {
    throw new Error(
      `Parity mismatch: restaurants.json (${parsedRestaurants.length}) != restaurants.csv (${restCsvRows})`
    );
  }
  if (parsedDishes.length !== dishCsvRows) {
    throw new Error(
      `Parity mismatch: dishes.json (${parsedDishes.length}) != dishes.csv (${dishCsvRows})`
    );
  }

  const closedActual = parsedRestaurants.filter((r) => !r.is_open).map((r) => r.id);
  const spiceZeroCount = parsedDishes.filter((d) => d.spice_level === 0).length;
  const dishesPerRest = new Map<string, number>();
  for (const d of parsedDishes) {
    dishesPerRest.set(d.restaurant_id, (dishesPerRest.get(d.restaurant_id) ?? 0) + 1);
  }
  const uneven = [...dishesPerRest.entries()].filter(([, c]) => c !== 25);

  console.log(`[seed] Audit: ${parsedRestaurants.length} restaurants, ${parsedDishes.length} dishes`);
  console.log(`[seed] Closed restaurants (${closedActual.length}): ${closedActual.join(", ")}`);
  console.log(`[seed] spice_level=0 dishes: ${spiceZeroCount}`);
  console.log(`[seed] Poisoned restaurants tracked: ${[...POISONED_IDS].join(", ")}`);
  if (uneven.length > 0) {
    console.warn(`[seed] Warning: uneven dish counts:`, uneven);
  }
  const missingClosed = [...CLOSED_EXPECTED].filter((id) => !closedActual.includes(id));
  if (missingClosed.length > 0) {
    console.warn(`[seed] Warning: expected closed IDs not closed: ${missingClosed.join(", ")}`);
  }

  const { db, pool } = createDb();
  try {
    for (const r of parsedRestaurants) {
      await db
        .insert(restaurants)
        .values({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          rawDescription: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        })
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            rawDescription: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            openHours: r.open_hours,
            isOpen: r.is_open,
            priceBand: r.price_band,
          },
        });
    }

    // Batch dishes in chunks of 250
    const chunkSize = 250;
    for (let i = 0; i < parsedDishes.length; i += chunkSize) {
      const chunk = parsedDishes.slice(i, i + chunkSize);
      for (const d of chunk) {
        await db
          .insert(dishes)
          .values({
            id: d.id,
            restaurantId: d.restaurant_id,
            name: d.name,
            vegType: d.veg_type,
            jainFriendly: d.jain_friendly,
            spiceLevel: d.spice_level,
            allergens: d.allergens,
            pricePaise: d.price * 100,
            prepMinutes: d.prep_minutes,
            rating: d.rating,
            isAvailable: true,
          })
          .onConflictDoUpdate({
            target: dishes.id,
            set: {
              restaurantId: d.restaurant_id,
              name: d.name,
              vegType: d.veg_type,
              jainFriendly: d.jain_friendly,
              spiceLevel: d.spice_level,
              allergens: d.allergens,
              pricePaise: d.price * 100,
              prepMinutes: d.prep_minutes,
              rating: d.rating,
              isAvailable: true,
            },
          });
      }
    }

    const blr = CITIES.bengaluru!;
    await db
      .insert(users)
      .values({
        id: "user_demo_twiggy",
        email: "demo@twiggy.local",
        passwordHash: hashDemoPassword("twiggy-demo-123"),
        name: "Aryan (Demo)",
        city: blr.name,
        lat: blr.lat,
        lng: blr.lng,
        defaultAddress: "12 MG Road, Indiranagar, Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
        budgetPaise: 80000,
        isEvalUser: false,
      })
      .onConflictDoNothing();

    console.log("[seed] Done seeding restaurants, dishes, and demo user.");
  } finally {
    await pool.end();
  }
}

seed().catch((err) => {
  console.error("[seed] Failed:", err);
  process.exit(1);
});
