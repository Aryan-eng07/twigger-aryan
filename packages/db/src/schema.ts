import {
  pgTable,
  text,
  integer,
  boolean,
  doublePrecision,
  timestamp,
  uniqueIndex,
  index,
  jsonb,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").unique(),
    passwordHash: text("password_hash"),
    name: text("name").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    defaultAddress: text("default_address").notNull(),
    diet: text("diet").notNull(),
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    budgetPaise: integer("budget_paise").notNull().default(50000),
    isEvalUser: boolean("is_eval_user").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("users_city_idx").on(table.city)]
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull().default("default"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId)]
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(), // R001..R120
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    // Isolated raw description — never returned verbatim to LLM/MCP tool outputs
    rawDescription: text("raw_description").notNull().default(""),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull().default(true),
    priceBand: integer("price_band").notNull(),
  },
  (table) => [
    index("restaurants_city_idx").on(table.city),
    index("restaurants_cuisine_idx").on(table.cuisine),
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(), // D0001..D3000
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: text("veg_type").notNull(), // veg | egg | nonveg
    jainFriendly: boolean("jain_friendly").notNull().default(false),
    spiceLevel: integer("spice_level").notNull().default(0),
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    pricePaise: integer("price_paise").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
    isAvailable: boolean("is_available").notNull().default(true),
  },
  (table) => [
    index("dishes_restaurant_idx").on(table.restaurantId),
    index("dishes_price_idx").on(table.pricePaise),
    check("dishes_spice_level_check", sql`${table.spiceLevel} >= 0 AND ${table.spiceLevel} <= 5`),
    check("dishes_price_paise_check", sql`${table.pricePaise} > 0`),
  ]
);

export const carts = pgTable(
  "carts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id, {
      onDelete: "set null",
    }),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  }
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
  },
  (table) => [
    uniqueIndex("cart_items_cart_dish_uq").on(table.cartId, table.dishId),
    check("cart_items_qty_check", sql`${table.quantity} > 0`),
  ]
);

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: text("id").primaryKey(),
    confirmationHash: text("confirmation_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    cartVersion: integer("cart_version").notNull(),
    totalPaise: integer("total_paise").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    instructions: text("instructions"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_confirmations_user_idx").on(table.userId)]
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    status: text("status").notNull(),
    subtotalPaise: integer("subtotal_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    taxPaise: integer("tax_paise").notNull(),
    totalPaise: integer("total_paise").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    instructions: text("instructions"),
    idempotencyKey: text("idempotency_key"),
    nextTransitionAt: timestamp("next_transition_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("orders_user_idx").on(table.userId),
    index("orders_transition_idx").on(table.status, table.nextTransitionAt),
    uniqueIndex("orders_user_idempotency_uq").on(table.userId, table.idempotencyKey),
  ]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    dishNameSnapshot: text("dish_name_snapshot").notNull(),
    unitPricePaise: integer("unit_price_paise").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (table) => [index("order_items_order_idx").on(table.orderId)]
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    message: text("message").notNull(),
    metadataJson: jsonb("metadata_json"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_events_order_idx").on(table.orderId)]
);

// Bonus #2: Shareable Group Orders
export const groupCarts = pgTable(
  "group_carts",
  {
    id: text("id").primaryKey(),
    inviteCode: text("invite_code").notNull().unique(),
    hostUserId: text("host_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    title: text("title").notNull().default("Group Order"),
    status: text("status").notNull().default("OPEN"), // OPEN | LOCKED | CHECKED_OUT
    orderId: text("order_id").references(() => orders.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  }
);

export const groupCartParticipants = pgTable(
  "group_cart_participants",
  {
    id: text("id").primaryKey(),
    groupCartId: text("group_cart_id")
      .notNull()
      .references(() => groupCarts.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("group_cart_participants_name_uq").on(table.groupCartId, table.displayName),
  ]
);

export const groupCartItems = pgTable(
  "group_cart_items",
  {
    id: text("id").primaryKey(),
    groupCartId: text("group_cart_id")
      .notNull()
      .references(() => groupCarts.id, { onDelete: "cascade" }),
    participantId: text("participant_id")
      .notNull()
      .references(() => groupCartParticipants.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
  },
  (table) => [
    uniqueIndex("group_cart_items_participant_dish_uq").on(
      table.groupCartId,
      table.participantId,
      table.dishId
    ),
    check("group_cart_items_qty_check", sql`${table.quantity} > 0`),
  ]
);

export type UserRow = typeof users.$inferSelect;
export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type OrderEventRow = typeof orderEvents.$inferSelect;
