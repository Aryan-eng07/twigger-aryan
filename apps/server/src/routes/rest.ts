import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  AddGroupOrderItemSchema,
  AddToCartInputSchema,
  CancelOrderInputSchema,
  CreateGroupOrderSchema,
  DEFAULT_BUDGET_INR,
  DomainError,
  EvalTokenRequestSchema,
  GetMenuInputSchema,
  LoginRequestSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  RegisterRequestSchema,
  SearchRestaurantsInputSchema,
  UpdateCartItemInputSchema,
  UpdateProfileSchema,
} from "@twiggy/contracts";
import { eq, sql, users, type TwiggyDb, type UserRow } from "@twiggy/db";
import { normalizeAllergens, normalizeCity, normalizeDiet, paiseToInr } from "@twiggy/domain";
import {
  authenticateBearer,
  extractBearerToken,
  generateId,
  hashPassword,
  issueApiToken,
  revokeApiToken,
  verifyPassword,
} from "../auth.js";
import type { CommerceService } from "../services/commerce.js";
import type { OrderStatusPoller } from "../workers/order-poller.js";

function publicUser(user: UserRow) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    city: user.city,
    lat: user.lat,
    lng: user.lng,
    default_address: user.defaultAddress,
    diet: user.diet,
    allergens: user.allergens,
    budget_inr: paiseToInr(user.budgetPaise),
  };
}

async function requireUser(db: TwiggyDb, req: FastifyRequest): Promise<UserRow> {
  return authenticateBearer(db, req.headers.authorization);
}

export async function registerRestRoutes(
  app: FastifyInstance,
  db: TwiggyDb,
  service: CommerceService,
  poller: OrderStatusPoller
) {
  app.get("/healthz", async () => {
    await db.execute(sql`SELECT 1`);
    return {
      ok: true,
      db: "connected",
      poller_heartbeat: poller.lastHeartbeatAt?.toISOString() ?? null,
    };
  });

  // Eval token endpoint (strict contract)
  app.post("/api/eval/token", async (req, reply) => {
    const parsed = EvalTokenRequestSchema.parse(req.body);
    const diet = normalizeDiet(parsed.diet);
    const allergens = normalizeAllergens(parsed.allergens);
    const city = normalizeCity(parsed.city);
    const budgetInr = parsed.budget ?? DEFAULT_BUDGET_INR;
    const lat = parsed.lat ?? city.lat;
    const lng = parsed.lng ?? city.lng;

    const userId = generateId("eval");
    await db.insert(users).values({
      id: userId,
      name: `Eval User (${city.name})`,
      city: city.name,
      lat,
      lng,
      defaultAddress: `${city.name} City Center`,
      diet,
      allergens,
      budgetPaise: Math.round(budgetInr * 100),
      isEvalUser: true,
    });

    const { token } = await issueApiToken(db, userId, "eval", 24);
    return reply.status(200).send({ token });
  });

  // Auth routes
  app.post("/api/auth/register", async (req, reply) => {
    const parsed = RegisterRequestSchema.parse(req.body);
    const email = parsed.email.trim().toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      throw new DomainError("VALIDATION_ERROR", "An account with this email already exists.", 409);
    }

    const city = normalizeCity(parsed.city);
    const diet = normalizeDiet(parsed.diet);
    const allergens = normalizeAllergens(parsed.allergens);
    const userId = generateId("usr");

    await db.insert(users).values({
      id: userId,
      email,
      passwordHash: hashPassword(parsed.password),
      name: parsed.name.trim(),
      city: city.name,
      lat: city.lat,
      lng: city.lng,
      defaultAddress: parsed.default_address?.trim() || `${city.name} Central`,
      diet,
      allergens,
      budgetPaise: Math.round(parsed.budget * 100),
      isEvalUser: false,
    });

    const [created] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const { token } = await issueApiToken(db, userId, "web");
    return reply.status(201).send({ token, user: publicUser(created!) });
  });

  app.post("/api/auth/login", async (req) => {
    const parsed = LoginRequestSchema.parse(req.body);
    const email = parsed.email.trim().toLowerCase();
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    if (!user || !verifyPassword(parsed.password, user.passwordHash)) {
      throw new DomainError("UNAUTHORIZED", "Invalid email or password.", 401);
    }
    const { token } = await issueApiToken(db, user.id, "web");
    return { token, user: publicUser(user) };
  });

  app.post("/api/auth/logout", async (req) => {
    const raw = extractBearerToken(req.headers.authorization);
    if (raw) await revokeApiToken(db, raw);
    return { ok: true };
  });

  app.get("/api/me", async (req) => {
    const user = await requireUser(db, req);
    return { user: publicUser(user) };
  });

  // G2: Preference memory from past orders ("your usual from ...?")
  app.get("/api/me/memory", async (req) => {
    const user = await requireUser(db, req);
    const pastOrders = await service.listOrders(user);
    const freq = new Map<string, number>();
    for (const o of pastOrders) {
      freq.set(o.restaurant_name, (freq.get(o.restaurant_name) ?? 0) + 1);
    }
    const favoriteRestaurants = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, order_count]) => ({ name, order_count }));
    return {
      total_orders: pastOrders.length,
      last_order: pastOrders[0] ?? null,
      favorite_restaurants: favoriteRestaurants,
    };
  });

  app.patch("/api/me", async (req) => {
    const user = await requireUser(db, req);
    const parsed = UpdateProfileSchema.parse(req.body);

    const updates: Partial<typeof users.$inferInsert> = {};
    if (parsed.name !== undefined) updates.name = parsed.name.trim();
    if (parsed.city !== undefined) {
      const city = normalizeCity(parsed.city);
      updates.city = city.name;
      updates.lat = parsed.lat ?? city.lat;
      updates.lng = parsed.lng ?? city.lng;
    } else {
      if (parsed.lat !== undefined) updates.lat = parsed.lat;
      if (parsed.lng !== undefined) updates.lng = parsed.lng;
    }
    if (parsed.diet !== undefined) updates.diet = normalizeDiet(parsed.diet);
    if (parsed.allergens !== undefined) updates.allergens = normalizeAllergens(parsed.allergens);
    if (parsed.budget !== undefined) updates.budgetPaise = Math.round(parsed.budget * 100);
    if (parsed.default_address !== undefined) updates.defaultAddress = parsed.default_address.trim();

    if (Object.keys(updates).length > 0) {
      await db.update(users).set(updates).where(eq(users.id, user.id));
    }

    const [fresh] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
    return { user: publicUser(fresh!) };
  });

  // Restaurant & Menu REST mirrors
  app.get("/api/restaurants", async (req) => {
    const user = await requireUser(db, req);
    const q = req.query as Record<string, string | undefined>;
    const input = SearchRestaurantsInputSchema.parse({
      city: q.city,
      cuisine: q.cuisine,
      query: q.query,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      open_only: q.open_only === "true",
      veg_only: q.veg_only === "true",
      spice_min: q.spice_min ? Number(q.spice_min) : undefined,
    });
    return service.searchRestaurants(user, input);
  });

  app.get("/api/restaurants/:id/menu", async (req) => {
    const user = await requireUser(db, req);
    const { id } = req.params as { id: string };
    const q = req.query as Record<string, string | undefined>;
    const input = GetMenuInputSchema.parse({
      restaurant_id: id,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      min_spice: q.min_spice ? Number(q.min_spice) : undefined,
      max_spice: q.max_spice ? Number(q.max_spice) : undefined,
      query: q.query,
      include_ineligible: q.include_ineligible === "true",
    });
    return service.getMenu(user, input);
  });

  // Cart REST mirrors
  app.get("/api/cart", async (req) => {
    const user = await requireUser(db, req);
    return service.viewCart(user);
  });

  app.post("/api/cart/items", async (req) => {
    const user = await requireUser(db, req);
    const input = AddToCartInputSchema.parse(req.body);
    return service.addToCart(user, input);
  });

  app.patch("/api/cart/items/:dishId", async (req) => {
    const user = await requireUser(db, req);
    const { dishId } = req.params as { dishId: string };
    const body = req.body as { quantity: number };
    const input = UpdateCartItemInputSchema.parse({ dish_id: dishId, quantity: body.quantity });
    return service.updateCartItem(user, input);
  });

  app.delete("/api/cart/items/:dishId", async (req) => {
    const user = await requireUser(db, req);
    const { dishId } = req.params as { dishId: string };
    return service.removeFromCart(user, { dish_id: dishId });
  });

  app.delete("/api/cart", async (req) => {
    const user = await requireUser(db, req);
    return service.clearCart(user);
  });

  // Order REST mirrors
  app.get("/api/orders", async (req) => {
    const user = await requireUser(db, req);
    return { orders: await service.listOrders(user) };
  });

  app.post("/api/orders/preview", async (req) => {
    const user = await requireUser(db, req);
    const input = PreviewOrderInputSchema.parse(req.body ?? {});
    return service.previewOrder(user, input);
  });

  app.post("/api/orders", async (req) => {
    const user = await requireUser(db, req);
    const input = PlaceOrderInputSchema.parse(req.body);
    return service.placeOrder(user, input);
  });

  app.get("/api/orders/:id", async (req) => {
    const user = await requireUser(db, req);
    const { id } = req.params as { id: string };
    return service.trackOrder(user, id);
  });

  app.post("/api/orders/:id/cancel", async (req) => {
    const user = await requireUser(db, req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reason?: string };
    const input = CancelOrderInputSchema.parse({ order_id: id, reason: body.reason });
    return service.cancelOrder(user, input);
  });

  // SSE Live Order Tracking
  app.get("/api/orders/:id/stream", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { token?: string };
    const authHeader = req.headers.authorization ?? (q.token ? `Bearer ${q.token}` : undefined);
    const user = await authenticateBearer(db, authHeader);
    const { id } = req.params as { id: string };

    // Verify access before opening SSE stream
    const initial = await service.trackOrder(user, id);

    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sendEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent("order", initial);
    let lastEventCount = initial.events.length;
    let lastStatus = initial.status;

    const timer = setInterval(async () => {
      try {
        const snapshot = await service.trackOrder(user, id);
        if (snapshot.status !== lastStatus || snapshot.events.length !== lastEventCount) {
          lastStatus = snapshot.status;
          lastEventCount = snapshot.events.length;
          sendEvent("order", snapshot);
        }
        if (snapshot.status === "DELIVERED" || snapshot.status === "CANCELLED") {
          clearInterval(timer);
          sendEvent("done", { status: snapshot.status });
          reply.raw.end();
        }
      } catch {
        clearInterval(timer);
        reply.raw.end();
      }
    }, 2000);

    req.raw.on("close", () => {
      clearInterval(timer);
    });

    reply.hijack();
  });

  // Bonus #2: Shareable Group Orders
  app.post("/api/group-orders", async (req, reply) => {
    const user = await requireUser(db, req);
    const parsed = CreateGroupOrderSchema.parse(req.body);
    const group = await service.createGroupOrder(user, parsed.restaurant_id, parsed.title);
    return reply.status(201).send(group);
  });

  app.get("/api/group-orders/:inviteCode", async (req) => {
    const { inviteCode } = req.params as { inviteCode: string };
    return service.getGroupOrder(inviteCode);
  });

  app.post("/api/group-orders/:inviteCode/items", async (req) => {
    const { inviteCode } = req.params as { inviteCode: string };
    const parsed = AddGroupOrderItemSchema.parse(req.body);
    return service.addGroupOrderItem(
      inviteCode,
      parsed.participant_name,
      parsed.dish_id,
      parsed.quantity
    );
  });

  app.post("/api/group-orders/:inviteCode/lock", async (req) => {
    const user = await requireUser(db, req);
    const { inviteCode } = req.params as { inviteCode: string };
    return service.lockGroupOrder(user, inviteCode);
  });
}
