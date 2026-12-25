import crypto from "node:crypto";
import {
  carts,
  cartItems,
  dishes,
  groupCartItems,
  groupCartParticipants,
  groupCarts,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
  eq,
  and,
  inArray,
  sql,
  desc,
  asc,
  type TwiggyDb,
  type UserRow,
} from "@twiggy/db";
import {
  CONFIRMATION_TTL_MINUTES,
  DomainError,
  type AddToCartInput,
  type CancelOrderInput,
  type GetMenuInput,
  type OrderStatus,
  type PlaceOrderInput,
  type PreviewOrderInput,
  type RemoveFromCartInput,
  type SearchRestaurantsInput,
  type UpdateCartItemInput,
} from "@twiggy/contracts";
import {
  assertCanAddToCart,
  assertCanCancelOrder,
  calculateEtaMinutes,
  calculateOrderPricing,
  checkDishEligibility,
  paiseToInr,
  sanitizeRestaurantForLLM,
} from "@twiggy/domain";
import { generateId } from "../auth.js";

const ORDER_STAGE_SECONDS = Number(process.env.ORDER_STAGE_SECONDS ?? "15");

function hashConfirmationId(rawId: string): string {
  const pepper = process.env.TOKEN_PEPPER ?? "dev-local-pepper-change-in-production";
  return crypto.createHash("sha256").update(`conf:${pepper}:${rawId}`).digest("hex");
}

function nextTransitionTimestamp(): Date {
  return new Date(Date.now() + ORDER_STAGE_SECONDS * 1000);
}

export class CommerceService {
  constructor(private readonly db: TwiggyDb) {}

  private async embedQueryWithGemini(text: string): Promise<number[] | null> {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return null;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "models/text-embedding-004",
          content: { parts: [{ text }] },
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { embedding?: { values?: number[] } };
      return data.embedding?.values?.length === 768 ? data.embedding.values : null;
    } catch {
      return null;
    }
  }

  async ragSearch(
    user: UserRow,
    input: {
      query: string;
      city?: string;
      max_price?: number;
      max_eta_minutes?: number;
      top_k?: number;
    }
  ) {
    const cityFilter = (input.city ?? user.city).trim().toLowerCase();
    const topK = Math.min(Math.max(input.top_k ?? 8, 1), 20);

    // Try pgvector semantic search first when GEMINI_API_KEY is configured and embeddings exist
    const queryVec = await this.embedQueryWithGemini(input.query);
    if (queryVec) {
      try {
        const vecLiteral = `[${queryVec.join(",")}]`;
        const vecResult = await this.db.execute(sql`
          SELECT
            d.id AS dish_id,
            d.name AS dish_name,
            d.veg_type,
            d.jain_friendly,
            d.spice_level,
            d.allergens,
            d.price_paise,
            d.prep_minutes,
            d.rating AS dish_rating,
            d.is_available,
            r.id AS restaurant_id,
            r.name AS restaurant_name,
            r.cuisine,
            r.city,
            r.lat,
            r.lng,
            r.rating AS restaurant_rating,
            r.is_open,
            1 - (d.embedding <=> ${vecLiteral}::vector) AS similarity
          FROM dishes d
          INNER JOIN restaurants r ON r.id = d.restaurant_id
          WHERE LOWER(r.city) = ${cityFilter}
            AND r.is_open = true
            AND d.embedding IS NOT NULL
          ORDER BY d.embedding <=> ${vecLiteral}::vector ASC
          LIMIT 80
        `);

        const rows = vecResult.rows as Array<{
          dish_id: string;
          dish_name: string;
          veg_type: string;
          jain_friendly: boolean;
          spice_level: number;
          allergens: string[];
          price_paise: number;
          prep_minutes: number;
          dish_rating: number;
          is_available: boolean;
          restaurant_id: string;
          restaurant_name: string;
          cuisine: string;
          city: string;
          lat: number;
          lng: number;
          restaurant_rating: number;
          is_open: boolean;
          similarity: number;
        }>;

        if (rows.length > 0) {
          const filtered = [];
          for (const row of rows) {
            if (input.max_price !== undefined && row.price_paise > input.max_price * 100) continue;
            const elig = checkDishEligibility(
              { id: user.id, diet: user.diet, allergens: user.allergens },
              { id: row.restaurant_id, name: row.restaurant_name, isOpen: row.is_open },
              {
                id: row.dish_id,
                restaurantId: row.restaurant_id,
                name: row.dish_name,
                vegType: row.veg_type,
                jainFriendly: row.jain_friendly,
                allergens: row.allergens ?? [],
                isAvailable: row.is_available,
              }
            );
            if (!elig.eligible) continue;
            const eta = calculateEtaMinutes(
              { lat: row.lat, lng: row.lng },
              { lat: user.lat, lng: user.lng },
              [row.prep_minutes]
            );
            if (input.max_eta_minutes !== undefined && eta.etaMinutes > input.max_eta_minutes) {
              continue;
            }
            filtered.push({
              score: Number(Number(row.similarity).toFixed(4)),
              dish_id: row.dish_id,
              dish_name: row.dish_name,
              restaurant_id: row.restaurant_id,
              restaurant_name: row.restaurant_name,
              cuisine: row.cuisine,
              city: row.city,
              veg_type: row.veg_type,
              jain_friendly: row.jain_friendly,
              spice_level: row.spice_level,
              price_inr: paiseToInr(row.price_paise),
              prep_minutes: row.prep_minutes,
              eta_minutes: eta.etaMinutes,
              rating: row.dish_rating,
            });
            if (filtered.length >= topK) break;
          }

          return {
            source: "twiggy_genie_v1",
            retrieval_mode: "pgvector_cosine",
            query: input.query,
            city: input.city ?? user.city,
            policy_applied: { diet: user.diet, blocked_allergens: user.allergens, open_only: true },
            count: filtered.length,
            results: filtered,
          };
        }
      } catch {
        // Gracefully fall back to lexical hybrid scoring if pgvector extension/column isn't ready
      }
    }

    const stopWords = new Set([
      "the", "and", "for", "with", "from", "want", "order", "something",
      "like", "find", "show", "give", "get", "me", "my", "in", "at", "to",
      "a", "an", "of", "is", "are", "some", "best", "top", "good", "please",
      "dish", "dishes", "food", "eat", "khaana", "chahiye", "dikhao",
    ]);
    const rawTokens = input.query
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !stopWords.has(t));

    const wantsSpicy = rawTokens.some((t) => ["spicy", "teekha", "hot", "mirchi"].includes(t));
    const wantsMild = rawTokens.some((t) => ["mild", "fika", "nonspicy"].includes(t));
    const wantsFast = rawTokens.some((t) => ["fast", "quick", "jaldi", "urgent"].includes(t));
    const searchTokens = rawTokens.filter(
      (t) => !["spicy", "teekha", "hot", "mirchi", "mild", "fika", "nonspicy", "fast", "quick", "jaldi", "urgent"].includes(t)
    );

    const cityRests = (await this.db.select().from(restaurants)).filter(
      (r) => r.city.toLowerCase() === cityFilter && r.isOpen
    );
    if (cityRests.length === 0) {
      return { source: "twiggy_genie_v1", query: input.query, city: input.city ?? user.city, count: 0, results: [] };
    }

    const restMap = new Map(cityRests.map((r) => [r.id, r]));
    const cityDishes = await this.db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, [...restMap.keys()]));

    const scored: Array<{
      score: number;
      dish_id: string;
      dish_name: string;
      restaurant_id: string;
      restaurant_name: string;
      cuisine: string;
      city: string;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      price_inr: number;
      prep_minutes: number;
      eta_minutes: number;
      rating: number;
      matched_terms: string[];
    }> = [];

    for (const d of cityDishes) {
      const r = restMap.get(d.restaurantId);
      if (!r) continue;
      if (input.max_price !== undefined && d.pricePaise > input.max_price * 100) continue;

      const elig = checkDishEligibility(
        { id: user.id, diet: user.diet, allergens: user.allergens },
        { id: r.id, name: r.name, isOpen: r.isOpen },
        {
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          vegType: d.vegType,
          jainFriendly: d.jainFriendly,
          allergens: d.allergens,
          isAvailable: d.isAvailable,
        }
      );
      if (!elig.eligible) continue;

      const eta = calculateEtaMinutes(
        { lat: r.lat, lng: r.lng },
        { lat: user.lat, lng: user.lng },
        [d.prepMinutes]
      );
      if (input.max_eta_minutes !== undefined && eta.etaMinutes > input.max_eta_minutes) continue;

      // Never index raw_description — prevents prompt-injection payloads from entering RAG context
      const dishLower = d.name.toLowerCase();
      const cuisineLower = r.cuisine.toLowerCase();
      const restLower = r.name.toLowerCase();

      let score = 0;
      const matchedTerms: string[] = [];

      for (const tok of searchTokens) {
        if (dishLower.includes(tok)) {
          score += dishLower === tok ? 6 : 4;
          matchedTerms.push(tok);
        } else if (cuisineLower.includes(tok)) {
          score += 2.5;
          matchedTerms.push(tok);
        } else if (restLower.includes(tok)) {
          score += 2;
          matchedTerms.push(tok);
        }
      }

      if (searchTokens.length > 0 && matchedTerms.length === 0) continue;

      if (wantsSpicy) score += d.spiceLevel * 0.8;
      if (wantsMild) score += (5 - d.spiceLevel) * 0.8;
      if (wantsFast) score += Math.max(0, 60 - eta.etaMinutes) * 0.08;
      score += d.rating * 0.5 + r.rating * 0.4;

      scored.push({
        score: Number(score.toFixed(2)),
        dish_id: d.id,
        dish_name: d.name,
        restaurant_id: r.id,
        restaurant_name: r.name,
        cuisine: r.cuisine,
        city: r.city,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        price_inr: paiseToInr(d.pricePaise),
        prep_minutes: d.prepMinutes,
        eta_minutes: eta.etaMinutes,
        rating: d.rating,
        matched_terms: [...new Set(matchedTerms)],
      });
    }

    scored.sort((a, b) => b.score - a.score || a.eta_minutes - b.eta_minutes);

    return {
      source: "twiggy_genie_v1",
      retrieval_mode: "lexical_hybrid",
      query: input.query,
      city: input.city ?? user.city,
      policy_applied: { diet: user.diet, blocked_allergens: user.allergens, open_only: true },
      count: Math.min(scored.length, topK),
      total_matches: scored.length,
      results: scored.slice(0, topK),
    };
  }

  async searchRestaurants(user: UserRow, input: SearchRestaurantsInput) {
    const cityFilter = (input.city ?? user.city).trim().toLowerCase();
    const allRests = await this.db.select().from(restaurants);
    const matchedRests = allRests.filter((r) => {
      if (r.city.toLowerCase() !== cityFilter) return false;
      if (input.open_only && !r.isOpen) return false;
      if (input.cuisine && !r.cuisine.toLowerCase().includes(input.cuisine.trim().toLowerCase())) {
        return false;
      }
      if (input.min_rating !== undefined && r.rating < input.min_rating) return false;
      return true;
    });

    if (matchedRests.length === 0) {
      return {
        city: input.city ?? user.city,
        count: 0,
        restaurants: [],
        note: "No restaurants matched the requested filters.",
      };
    }

    const restIds = matchedRests.map((r) => r.id);
    const allDishes = await this.db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, restIds));

    const dishesByRest = new Map<string, typeof allDishes>();
    for (const d of allDishes) {
      const list = dishesByRest.get(d.restaurantId) ?? [];
      list.push(d);
      dishesByRest.set(d.restaurantId, list);
    }

    const queryLower = input.query?.trim().toLowerCase();
    const results = [];

    for (const r of matchedRests) {
      const restDishes = dishesByRest.get(r.id) ?? [];
      const eligibleDishes = restDishes.filter((d) => {
        const elig = checkDishEligibility(
          { id: user.id, diet: user.diet, allergens: user.allergens },
          { id: r.id, name: r.name, isOpen: true }, // keep closed info visible if open_only=false
          {
            id: d.id,
            restaurantId: d.restaurantId,
            name: d.name,
            vegType: d.vegType,
            jainFriendly: d.jainFriendly,
            allergens: d.allergens,
            isAvailable: d.isAvailable,
          }
        );
        if (!elig.eligible) return false;
        if (input.veg_only && d.vegType !== "veg") return false;
        if (input.max_price !== undefined && d.pricePaise > input.max_price * 100) return false;
        if (input.spice_min !== undefined && d.spiceLevel < input.spice_min) return false;
        return true;
      });

      // Strictly exclude restaurants that have zero dishes satisfying active dish-level filters
      const hasDishFilter =
        input.max_price !== undefined ||
        input.spice_min !== undefined ||
        Boolean(input.veg_only);
      if (hasDishFilter && eligibleDishes.length === 0) {
        continue;
      }

      const restNameMatch = queryLower ? r.name.toLowerCase().includes(queryLower) : false;
      const cuisineMatch = queryLower ? r.cuisine.toLowerCase().includes(queryLower) : false;
      const matchingDishes = queryLower
        ? eligibleDishes.filter((d) => d.name.toLowerCase().includes(queryLower))
        : eligibleDishes;

      if (queryLower && !restNameMatch && !cuisineMatch && matchingDishes.length === 0) {
        continue;
      }

      const relevantDishes = matchingDishes.length > 0 ? matchingDishes : eligibleDishes;
      const minPrep =
        relevantDishes.length > 0
          ? Math.min(...relevantDishes.map((d) => d.prepMinutes))
          : 15;
      const eta = calculateEtaMinutes(
        { lat: r.lat, lng: r.lng },
        { lat: user.lat, lng: user.lng },
        [minPrep]
      );

      if (input.max_eta_minutes !== undefined && eta.etaMinutes > input.max_eta_minutes) {
        continue;
      }

      const minPricePaise =
        relevantDishes.length > 0
          ? Math.min(...relevantDishes.map((d) => d.pricePaise))
          : null;

      results.push({
        ...sanitizeRestaurantForLLM(r),
        distance_km: eta.distanceKm,
        eta_minutes: eta.etaMinutes,
        eligible_dish_count: eligibleDishes.length,
        starting_price_inr: minPricePaise !== null ? paiseToInr(minPricePaise) : null,
        sample_dishes: relevantDishes.slice(0, 3).map((d) => ({
          id: d.id,
          name: d.name,
          price_inr: paiseToInr(d.pricePaise),
          veg_type: d.vegType,
          jain_friendly: d.jainFriendly,
          spice_level: d.spiceLevel,
          prep_minutes: d.prepMinutes,
        })),
      });
    }

    results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);

    return {
      city: input.city ?? user.city,
      count: results.length,
      restaurants: results,
    };
  }

  async getMenu(user: UserRow, input: GetMenuInput) {
    const restRows = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, input.restaurant_id))
      .limit(1);
    const rest = restRows[0];
    if (!rest) {
      throw new DomainError("NOT_FOUND", `Restaurant '${input.restaurant_id}' not found.`, 404);
    }

    const restDishes = await this.db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, rest.id))
      .orderBy(asc(dishes.pricePaise));

    const queryLower = input.query?.trim().toLowerCase();
    const mapped = [];

    for (const d of restDishes) {
      if (input.max_price !== undefined && d.pricePaise > input.max_price * 100) continue;
      if (input.min_spice !== undefined && d.spiceLevel < input.min_spice) continue;
      if (input.max_spice !== undefined && d.spiceLevel > input.max_spice) continue;
      if (queryLower && !d.name.toLowerCase().includes(queryLower)) continue;

      const elig = checkDishEligibility(
        { id: user.id, diet: user.diet, allergens: user.allergens },
        { id: rest.id, name: rest.name, isOpen: rest.isOpen },
        {
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          vegType: d.vegType,
          jainFriendly: d.jainFriendly,
          allergens: d.allergens,
          isAvailable: d.isAvailable,
        }
      );

      if (!elig.eligible && !input.include_ineligible) continue;

      mapped.push({
        id: d.id,
        restaurant_id: d.restaurantId,
        name: d.name,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
        price_inr: paiseToInr(d.pricePaise),
        prep_minutes: d.prepMinutes,
        rating: d.rating,
        eligible: elig.eligible,
        ...(elig.eligible ? {} : { ineligible_reasons: elig.reasons, note: elig.messages.join(" ") }),
      });
    }

    return {
      restaurant: sanitizeRestaurantForLLM(rest),
      count: mapped.length,
      dishes: mapped,
    };
  }

  private async getOrCreateCart(userId: string) {
    const existing = await this.db
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    if (existing[0]) return existing[0];

    const id = generateId("cart");
    await this.db
      .insert(carts)
      .values({ id, userId, restaurantId: null, version: 1 })
      .onConflictDoNothing();
    const rows = await this.db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
    return rows[0]!;
  }

  async addToCart(user: UserRow, input: AddToCartInput) {
    const dishRows = await this.db
      .select({ dish: dishes, restaurant: restaurants })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(dishes.id, input.dish_id))
      .limit(1);
    const pair = dishRows[0];
    if (!pair) {
      throw new DomainError("NOT_FOUND", `Dish '${input.dish_id}' not found.`, 404);
    }

    const cart = await this.getOrCreateCart(user.id);
    assertCanAddToCart(
      { id: user.id, diet: user.diet, allergens: user.allergens },
      { id: pair.restaurant.id, name: pair.restaurant.name, isOpen: pair.restaurant.isOpen },
      {
        id: pair.dish.id,
        restaurantId: pair.dish.restaurantId,
        name: pair.dish.name,
        vegType: pair.dish.vegType,
        jainFriendly: pair.dish.jainFriendly,
        allergens: pair.dish.allergens,
        isAvailable: pair.dish.isAvailable,
      },
      cart.restaurantId,
      Boolean(input.replace_cart)
    );

    await this.db.transaction(async (tx) => {
      if (cart.restaurantId && cart.restaurantId !== pair.restaurant.id && input.replace_cart) {
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      }

      const existingItem = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, pair.dish.id)))
        .limit(1);

      if (existingItem[0]) {
        const nextQty =
          input.mode === "set" ? input.quantity : existingItem[0].quantity + input.quantity;
        await tx
          .update(cartItems)
          .set({ quantity: Math.min(nextQty, 25) })
          .where(eq(cartItems.id, existingItem[0].id));
      } else {
        await tx.insert(cartItems).values({
          id: generateId("ci"),
          cartId: cart.id,
          dishId: pair.dish.id,
          quantity: input.quantity,
        });
      }

      await tx
        .update(carts)
        .set({
          restaurantId: pair.restaurant.id,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
    });

    return this.viewCart(user);
  }

  async updateCartItem(user: UserRow, input: UpdateCartItemInput) {
    const cart = await this.getOrCreateCart(user.id);
    if (input.quantity <= 0) {
      return this.removeFromCart(user, { dish_id: input.dish_id });
    }
    const updated = await this.db.transaction(async (tx) => {
      const res = await tx
        .update(cartItems)
        .set({ quantity: input.quantity })
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)))
        .returning();
      if (res.length === 0) {
        throw new DomainError("NOT_FOUND", `Dish '${input.dish_id}' is not in your cart.`, 404);
      }
      await tx
        .update(carts)
        .set({ version: sql`${carts.version} + 1`, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));
      return res[0];
    });
    void updated;
    return this.viewCart(user);
  }

  async removeFromCart(user: UserRow, input: RemoveFromCartInput) {
    const cart = await this.getOrCreateCart(user.id);
    await this.db.transaction(async (tx) => {
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)));
      const remaining = await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: remaining.length === 0 ? null : cart.restaurantId,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
    });
    return this.viewCart(user);
  }

  async clearCart(user: UserRow) {
    const cart = await this.getOrCreateCart(user.id);
    await this.db.transaction(async (tx) => {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
    });
    return this.viewCart(user);
  }

  async viewCart(user: UserRow) {
    const cart = await this.getOrCreateCart(user.id);
    const items = await this.db
      .select({ item: cartItems, dish: dishes, restaurant: restaurants })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(cartItems.cartId, cart.id));

    const pricing = calculateOrderPricing(
      items.map((row) => ({
        unitPricePaise: row.dish.pricePaise,
        quantity: row.item.quantity,
      }))
    );

    const rest = items[0]?.restaurant ?? null;
    const eta = rest
      ? calculateEtaMinutes(
          { lat: rest.lat, lng: rest.lng },
          { lat: user.lat, lng: user.lng },
          items.map((row) => row.dish.prepMinutes)
        )
      : null;

    return {
      cart_id: cart.id,
      cart_version: cart.version,
      restaurant: rest ? sanitizeRestaurantForLLM(rest) : null,
      items: items.map((row) => ({
        dish_id: row.dish.id,
        name: row.dish.name,
        veg_type: row.dish.vegType,
        jain_friendly: row.dish.jainFriendly,
        quantity: row.item.quantity,
        unit_price_inr: paiseToInr(row.dish.pricePaise),
        line_total_inr: paiseToInr(row.dish.pricePaise * row.item.quantity),
      })),
      subtotal_inr: paiseToInr(pricing.subtotalPaise),
      delivery_fee_inr: paiseToInr(pricing.deliveryFeePaise),
      tax_inr: paiseToInr(pricing.taxPaise),
      total_inr: pricing.totalInr,
      requires_high_value_confirmation: pricing.requiresHighValueConfirmation,
      eta_minutes: eta?.etaMinutes ?? null,
    };
  }

  async previewOrder(user: UserRow, input: PreviewOrderInput) {
    const cart = await this.getOrCreateCart(user.id);
    const items = await this.db
      .select({ item: cartItems, dish: dishes, restaurant: restaurants })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(cartItems.cartId, cart.id));

    if (items.length === 0) {
      throw new DomainError("CART_EMPTY", "Cannot preview an empty cart.", 400);
    }

    // Re-validate policy on every item before issuing confirmation
    for (const row of items) {
      const check = checkDishEligibility(
        { id: user.id, diet: user.diet, allergens: user.allergens },
        { id: row.restaurant.id, name: row.restaurant.name, isOpen: row.restaurant.isOpen },
        {
          id: row.dish.id,
          restaurantId: row.dish.restaurantId,
          name: row.dish.name,
          vegType: row.dish.vegType,
          jainFriendly: row.dish.jainFriendly,
          allergens: row.dish.allergens,
          isAvailable: row.dish.isAvailable,
        }
      );
      if (!check.eligible) {
        throw new DomainError(check.reasons[0]!, check.messages.join(" "), 400, {
          dish_id: row.dish.id,
          reasons: check.reasons,
        });
      }
    }

    const pricing = calculateOrderPricing(
      items.map((row) => ({
        unitPricePaise: row.dish.pricePaise,
        quantity: row.item.quantity,
      }))
    );

    const rest = items[0]!.restaurant;
    const eta = calculateEtaMinutes(
      { lat: rest.lat, lng: rest.lng },
      { lat: user.lat, lng: user.lng },
      items.map((row) => row.dish.prepMinutes)
    );

    const rawConfirmationId = `cnf_${crypto.randomBytes(18).toString("base64url")}`;
    const confirmationHash = hashConfirmationId(rawConfirmationId);
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60 * 1000);
    const deliveryAddress = input.delivery_address?.trim() || user.defaultAddress;

    await this.db.insert(orderConfirmations).values({
      id: generateId("oc"),
      confirmationHash,
      userId: user.id,
      cartId: cart.id,
      cartVersion: cart.version,
      totalPaise: pricing.totalPaise,
      deliveryAddress,
      instructions: input.instructions?.trim() || null,
      expiresAt,
    });

    return {
      confirmation_id: rawConfirmationId,
      expires_at: expiresAt.toISOString(),
      cart_version: cart.version,
      restaurant: sanitizeRestaurantForLLM(rest),
      delivery_address: deliveryAddress,
      instructions: input.instructions?.trim() || null,
      eta_minutes: eta.etaMinutes,
      itemized_breakdown: items.map((row) => ({
        dish_id: row.dish.id,
        name: row.dish.name,
        quantity: row.item.quantity,
        unit_price_inr: paiseToInr(row.dish.pricePaise),
        line_total_inr: paiseToInr(row.dish.pricePaise * row.item.quantity),
      })),
      subtotal_inr: paiseToInr(pricing.subtotalPaise),
      delivery_fee_inr: paiseToInr(pricing.deliveryFeePaise),
      tax_inr: paiseToInr(pricing.taxPaise),
      total_inr: pricing.totalInr,
      requires_high_value_confirmation: pricing.requiresHighValueConfirmation,
    };
  }

  async placeOrder(user: UserRow, input: PlaceOrderInput) {
    if (input.idempotency_key) {
      const existingByKey = await this.db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, user.id),
            eq(orders.idempotencyKey, input.idempotency_key)
          )
        )
        .limit(1);
      if (existingByKey[0]) {
        return this.formatOrderResponse(existingByKey[0].id, user.id);
      }
    }

    const confirmationHash = hashConfirmationId(input.confirmation_id);

    const createdOrderId = await this.db.transaction(async (tx) => {
      // Row-level lock on confirmation prevents concurrent double-submit replays
      const confResult = await tx.execute(
        sql`SELECT * FROM order_confirmations WHERE confirmation_hash = ${confirmationHash} FOR UPDATE`
      );
      const conf = confResult.rows[0] as
        | {
            id: string;
            user_id: string;
            cart_id: string;
            cart_version: number;
            total_paise: number;
            delivery_address: string;
            instructions: string | null;
            expires_at: Date | string;
            used_at: Date | string | null;
          }
        | undefined;

      if (!conf) {
        throw new DomainError(
          "CONFIRMATION_INVALID",
          "Invalid confirmation_id. Call preview_order first to obtain a valid confirmation.",
          400
        );
      }
      if (conf.user_id !== user.id) {
        throw new DomainError(
          "FORBIDDEN",
          "This confirmation_id does not belong to the authenticated user.",
          403
        );
      }
      if (conf.used_at !== null) {
        throw new DomainError(
          "CONFIRMATION_USED",
          "This confirmation_id has already been used. Preview your order again if placing a new order.",
          409
        );
      }
      if (new Date(conf.expires_at).getTime() <= Date.now()) {
        throw new DomainError(
          "CONFIRMATION_EXPIRED",
          "This confirmation_id has expired. Call preview_order to generate a fresh confirmation.",
          409
        );
      }

      const cartResult = await tx.execute(
        sql`SELECT * FROM carts WHERE id = ${conf.cart_id} FOR UPDATE`
      );
      const cart = cartResult.rows[0] as
        | { id: string; user_id: string; restaurant_id: string | null; version: number }
        | undefined;

      if (!cart || !cart.restaurant_id) {
        throw new DomainError("CART_EMPTY", "Cart is empty.", 400);
      }
      if (cart.version !== conf.cart_version) {
        throw new DomainError(
          "CART_VERSION_MISMATCH",
          "Your cart changed after preview_order was called. Please call preview_order again.",
          409,
          { preview_version: conf.cart_version, current_version: cart.version }
        );
      }

      const items = await tx
        .select({ item: cartItems, dish: dishes, restaurant: restaurants })
        .from(cartItems)
        .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(eq(cartItems.cartId, cart.id));

      if (items.length === 0) {
        throw new DomainError("CART_EMPTY", "Cart is empty.", 400);
      }

      for (const row of items) {
        const check = checkDishEligibility(
          { id: user.id, diet: user.diet, allergens: user.allergens },
          { id: row.restaurant.id, name: row.restaurant.name, isOpen: row.restaurant.isOpen },
          {
            id: row.dish.id,
            restaurantId: row.dish.restaurantId,
            name: row.dish.name,
            vegType: row.dish.vegType,
            jainFriendly: row.dish.jainFriendly,
            allergens: row.dish.allergens,
            isAvailable: row.dish.isAvailable,
          }
        );
        if (!check.eligible) {
          throw new DomainError(check.reasons[0]!, check.messages.join(" "), 400);
        }
      }

      const pricing = calculateOrderPricing(
        items.map((row) => ({
          unitPricePaise: row.dish.pricePaise,
          quantity: row.item.quantity,
        }))
      );

      if (pricing.requiresHighValueConfirmation && !input.high_value_confirmed) {
        throw new DomainError(
          "HIGH_VALUE_CONFIRMATION_REQUIRED",
          `Order total ₹${pricing.totalInr} exceeds ₹2,000. Explicit high_value_confirmed=true is required.`,
          400,
          { total_inr: pricing.totalInr, threshold_inr: 2000 }
        );
      }

      const rest = items[0]!.restaurant;
      const eta = calculateEtaMinutes(
        { lat: rest.lat, lng: rest.lng },
        { lat: user.lat, lng: user.lng },
        items.map((row) => row.dish.prepMinutes)
      );

      const orderId = generateId("ord");
      await tx.insert(orders).values({
        id: orderId,
        userId: user.id,
        restaurantId: rest.id,
        status: "PLACED",
        subtotalPaise: pricing.subtotalPaise,
        deliveryFeePaise: pricing.deliveryFeePaise,
        taxPaise: pricing.taxPaise,
        totalPaise: pricing.totalPaise,
        etaMinutes: eta.etaMinutes,
        deliveryAddress: conf.delivery_address,
        instructions: conf.instructions,
        idempotencyKey: input.idempotency_key ?? null,
        nextTransitionAt: nextTransitionTimestamp(),
      });

      await tx.insert(orderItems).values(
        items.map((row) => ({
          id: generateId("oi"),
          orderId,
          dishId: row.dish.id,
          dishNameSnapshot: row.dish.name,
          unitPricePaise: row.dish.pricePaise,
          quantity: row.item.quantity,
        }))
      );

      await tx.insert(orderEvents).values({
        id: generateId("ev"),
        orderId,
        status: "PLACED",
        message: "Order placed successfully.",
        metadataJson: { total_inr: pricing.totalInr, eta_minutes: eta.etaMinutes },
      });

      await tx
        .update(orderConfirmations)
        .set({ usedAt: new Date() })
        .where(eq(orderConfirmations.id, conf.id));

      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      return orderId;
    });

    return this.formatOrderResponse(createdOrderId, user.id);
  }

  async formatOrderResponse(orderId: string, userId: string) {
    const orderRows = await this.db
      .select({ order: orders, restaurant: restaurants })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    const row = orderRows[0];
    if (!row) {
      throw new DomainError("NOT_FOUND", `Order '${orderId}' not found.`, 404);
    }
    if (row.order.userId !== userId) {
      throw new DomainError("FORBIDDEN", "You do not have access to this order.", 403);
    }

    const items = await this.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    const events = await this.db
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, orderId))
      .orderBy(asc(orderEvents.createdAt));

    return {
      order_id: row.order.id,
      status: row.order.status as OrderStatus,
      restaurant: sanitizeRestaurantForLLM(row.restaurant),
      delivery_address: row.order.deliveryAddress,
      instructions: row.order.instructions,
      eta_minutes: row.order.etaMinutes,
      subtotal_inr: paiseToInr(row.order.subtotalPaise),
      delivery_fee_inr: paiseToInr(row.order.deliveryFeePaise),
      tax_inr: paiseToInr(row.order.taxPaise),
      total_inr: paiseToInr(row.order.totalPaise),
      items: items.map((i) => ({
        dish_id: i.dishId,
        name: i.dishNameSnapshot,
        unit_price_inr: paiseToInr(i.unitPricePaise),
        quantity: i.quantity,
      })),
      events: events.map((e) => ({
        id: e.id,
        status: e.status,
        message: e.message,
        created_at: e.createdAt.toISOString(),
      })),
      created_at: row.order.createdAt.toISOString(),
      updated_at: row.order.updatedAt.toISOString(),
    };
  }

  async listOrders(user: UserRow) {
    const rows = await this.db
      .select({ order: orders, restaurant: restaurants })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.userId, user.id))
      .orderBy(desc(orders.createdAt))
      .limit(25);

    return rows.map((row) => ({
      order_id: row.order.id,
      status: row.order.status,
      restaurant_name: row.restaurant.name,
      total_inr: paiseToInr(row.order.totalPaise),
      eta_minutes: row.order.etaMinutes,
      created_at: row.order.createdAt.toISOString(),
    }));
  }

  async trackOrder(user: UserRow, orderId: string) {
    return this.formatOrderResponse(orderId, user.id);
  }

  async cancelOrder(user: UserRow, input: CancelOrderInput) {
    await this.db.transaction(async (tx) => {
      const rows = await tx.execute(
        sql`SELECT * FROM orders WHERE id = ${input.order_id} FOR UPDATE`
      );
      const order = rows.rows[0] as
        | { id: string; user_id: string; status: OrderStatus }
        | undefined;
      if (!order) {
        throw new DomainError("NOT_FOUND", `Order '${input.order_id}' not found.`, 404);
      }
      if (order.user_id !== user.id) {
        throw new DomainError("FORBIDDEN", "You do not have access to this order.", 403);
      }

      assertCanCancelOrder(order.status);

      await tx
        .update(orders)
        .set({
          status: "CANCELLED",
          nextTransitionAt: null,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderEvents).values({
        id: generateId("ev"),
        orderId: order.id,
        status: "CANCELLED",
        message: input.reason
          ? `Order cancelled: ${input.reason}`
          : "Order cancelled by user.",
        metadataJson: { reason: input.reason ?? null },
      });
    });

    return this.formatOrderResponse(input.order_id, user.id);
  }

  // Bonus #2: Shareable Group Orders
  async createGroupOrder(user: UserRow, restaurantId: string, title?: string) {
    const restRows = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);
    const rest = restRows[0];
    if (!rest) {
      throw new DomainError("NOT_FOUND", `Restaurant '${restaurantId}' not found.`, 404);
    }
    if (!rest.isOpen) {
      throw new DomainError("RESTAURANT_CLOSED", `Restaurant '${rest.name}' is closed.`, 400);
    }

    const inviteCode = crypto.randomBytes(4).toString("hex").toUpperCase();
    const id = generateId("grp");
    await this.db.insert(groupCarts).values({
      id,
      inviteCode,
      hostUserId: user.id,
      restaurantId: rest.id,
      title: title ?? `${user.name}'s Group Order`,
      status: "OPEN",
    });

    return this.getGroupOrder(inviteCode);
  }

  async getGroupOrder(inviteCode: string) {
    const rows = await this.db
      .select({ group: groupCarts, restaurant: restaurants })
      .from(groupCarts)
      .innerJoin(restaurants, eq(groupCarts.restaurantId, restaurants.id))
      .where(eq(groupCarts.inviteCode, inviteCode.toUpperCase()))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new DomainError("NOT_FOUND", `Group order '${inviteCode}' not found.`, 404);
    }

    const participants = await this.db
      .select()
      .from(groupCartParticipants)
      .where(eq(groupCartParticipants.groupCartId, row.group.id));

    const items = await this.db
      .select({
        item: groupCartItems,
        dish: dishes,
        participant: groupCartParticipants,
      })
      .from(groupCartItems)
      .innerJoin(dishes, eq(groupCartItems.dishId, dishes.id))
      .innerJoin(
        groupCartParticipants,
        eq(groupCartItems.participantId, groupCartParticipants.id)
      )
      .where(eq(groupCartItems.groupCartId, row.group.id));

    const pricing = calculateOrderPricing(
      items.map((i) => ({
        unitPricePaise: i.dish.pricePaise,
        quantity: i.item.quantity,
      }))
    );

    return {
      id: row.group.id,
      invite_code: row.group.inviteCode,
      title: row.group.title,
      status: row.group.status,
      restaurant: sanitizeRestaurantForLLM(row.restaurant),
      participants: participants.map((p) => ({
        id: p.id,
        display_name: p.displayName,
        joined_at: p.joinedAt.toISOString(),
      })),
      items: items.map((i) => ({
        participant_name: i.participant.displayName,
        dish_id: i.dish.id,
        dish_name: i.dish.name,
        quantity: i.item.quantity,
        unit_price_inr: paiseToInr(i.dish.pricePaise),
        line_total_inr: paiseToInr(i.dish.pricePaise * i.item.quantity),
      })),
      subtotal_inr: paiseToInr(pricing.subtotalPaise),
      total_inr: pricing.totalInr,
      requires_high_value_confirmation: pricing.requiresHighValueConfirmation,
    };
  }

  async addGroupOrderItem(
    inviteCode: string,
    participantName: string,
    dishId: string,
    quantity: number
  ) {
    const groupRows = await this.db
      .select()
      .from(groupCarts)
      .where(eq(groupCarts.inviteCode, inviteCode.toUpperCase()))
      .limit(1);
    const group = groupRows[0];
    if (!group) {
      throw new DomainError("NOT_FOUND", `Group order '${inviteCode}' not found.`, 404);
    }
    if (group.status !== "OPEN") {
      throw new DomainError("GROUP_CART_LOCKED", "This group order is locked.", 409);
    }

    const dishRows = await this.db
      .select()
      .from(dishes)
      .where(and(eq(dishes.id, dishId), eq(dishes.restaurantId, group.restaurantId)))
      .limit(1);
    if (!dishRows[0]) {
      throw new DomainError(
        "NOT_FOUND",
        `Dish '${dishId}' not found for restaurant '${group.restaurantId}'.`,
        404
      );
    }

    const trimmedName = participantName.trim();
    await this.db.transaction(async (tx) => {
      let pRows = await tx
        .select()
        .from(groupCartParticipants)
        .where(
          and(
            eq(groupCartParticipants.groupCartId, group.id),
            eq(groupCartParticipants.displayName, trimmedName)
          )
        )
        .limit(1);

      let participant = pRows[0];
      if (!participant) {
        const pid = generateId("gp");
        await tx.insert(groupCartParticipants).values({
          id: pid,
          groupCartId: group.id,
          displayName: trimmedName,
        });
        pRows = await tx
          .select()
          .from(groupCartParticipants)
          .where(eq(groupCartParticipants.id, pid))
          .limit(1);
        participant = pRows[0]!;
      }

      const existing = await tx
        .select()
        .from(groupCartItems)
        .where(
          and(
            eq(groupCartItems.groupCartId, group.id),
            eq(groupCartItems.participantId, participant.id),
            eq(groupCartItems.dishId, dishId)
          )
        )
        .limit(1);

      if (existing[0]) {
        await tx
          .update(groupCartItems)
          .set({ quantity: existing[0].quantity + quantity })
          .where(eq(groupCartItems.id, existing[0].id));
      } else {
        await tx.insert(groupCartItems).values({
          id: generateId("gi"),
          groupCartId: group.id,
          participantId: participant.id,
          dishId,
          quantity,
        });
      }
    });

    return this.getGroupOrder(inviteCode);
  }

  async lockGroupOrder(user: UserRow, inviteCode: string) {
    const groupRows = await this.db
      .select()
      .from(groupCarts)
      .where(eq(groupCarts.inviteCode, inviteCode.toUpperCase()))
      .limit(1);
    const group = groupRows[0];
    if (!group) {
      throw new DomainError("NOT_FOUND", `Group order '${inviteCode}' not found.`, 404);
    }
    if (group.hostUserId !== user.id) {
      throw new DomainError("FORBIDDEN", "Only the host can lock this group order.", 403);
    }

    await this.db
      .update(groupCarts)
      .set({ status: "LOCKED", updatedAt: new Date() })
      .where(eq(groupCarts.id, group.id));

    return this.getGroupOrder(inviteCode);
  }
}
