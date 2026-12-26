import { streamText, tool, type CoreMessage, type ToolSet } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TWIGGY_SERVER_URL = (process.env.TWIGGY_SERVER_URL ?? "http://localhost:4000").replace(/\/+$/, "");

function pickModel() {
  if (process.env.GROQ_API_KEY) {
    const groq = createOpenAI({
      baseURL: "https://api.groq.com/openai/v1",
      apiKey: process.env.GROQ_API_KEY,
    });
    return groq(process.env.GROQ_MODEL ?? "openai/gpt-oss-20b");
  }
  if (process.env.GEMINI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY });
    return google(process.env.LLM_PRIMARY_MODEL ?? "gemini-3.5-flash-lite");
  }
  if (process.env.OPENROUTER_API_KEY) {
    const openrouter = createOpenAI({
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: process.env.OPENROUTER_API_KEY,
    });
    return openrouter(process.env.LLM_FALLBACK_MODEL ?? "google/gemini-2.5-flash");
  }
  throw new Error(
    "No LLM API key configured. Set GROQ_API_KEY, GEMINI_API_KEY, or OPENROUTER_API_KEY."
  );
}

/**
 * Compacts verbose MCP JSON payloads before they re-enter the LLM context,
 * slashing prompt tokens by ~65-80% while keeping every field needed for UI cards & tool calls.
 */
function compactToolResult(name: string, data: any): any {
  if (!data || typeof data !== "object" || data.error) return data;

  if (name === "rag_search" && Array.isArray(data.results)) {
    return {
      count: data.results.length,
      results: data.results.slice(0, 5).map((d: any) => ({
        dish_id: d.dish_id,
        dish_name: d.dish_name,
        restaurant_name: d.restaurant_name,
        cuisine: d.cuisine,
        price_inr: d.price_inr,
        rating: d.rating,
        eta_minutes: d.eta_minutes,
        spice_level: d.spice_level,
        veg_type: d.veg_type,
      })),
    };
  }

  if (name === "search_restaurants" && Array.isArray(data.restaurants)) {
    return {
      count: data.restaurants.length,
      restaurants: data.restaurants.slice(0, 5).map((r: any) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        eta_minutes: r.eta_minutes,
        starting_price_inr: r.starting_price_inr,
      })),
    };
  }

  if (name === "get_menu" && Array.isArray(data.dishes)) {
    return {
      restaurant: data.restaurant
        ? { id: data.restaurant.id, name: data.restaurant.name, is_open: data.restaurant.is_open }
        : undefined,
      count: data.dishes.length,
      dishes: data.dishes.slice(0, 10).map((d: any) => ({
        id: d.id,
        name: d.name,
        price_inr: d.price_inr,
        veg_type: d.veg_type,
        spice_level: d.spice_level,
        rating: d.rating,
      })),
    };
  }

  return data;
}

async function callMcpTool(
  bearerToken: string,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const client = new Client({ name: "twiggy-genie-web", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${TWIGGY_SERVER_URL}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  try {
    await client.connect(transport);
    const result = await client.callTool({ name, arguments: args });
    const textPart = Array.isArray(result.content)
      ? result.content.find((c): c is { type: "text"; text: string } => c.type === "text")
      : undefined;
    const parsed = textPart ? JSON.parse(textPart.text) : result;
    return compactToolResult(name, parsed);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return new Response(JSON.stringify({ error: "Missing Bearer token" }), { status: 401 });
  }

  const body = (await req.json()) as { messages: CoreMessage[] };
  // Keep last 6 messages and strip bulky historical tool payloads for older turns
  const rawMessages = Array.isArray(body.messages) ? body.messages.slice(-6) : [];
  const recentMessages: CoreMessage[] = [];
  rawMessages.forEach((m, idx) => {
    const isLatest = idx >= rawMessages.length - 2;
    if (!isLatest && m.role === "tool") return;
    if (!isLatest && m.role === "assistant" && Array.isArray(m.content)) {
      const textOnly = m.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" ");
      recentMessages.push({
        role: "assistant",
        content: textOnly || "[completed tool step]",
      });
      return;
    }
    recentMessages.push(m);
  });

  const lastUserText =
    [...recentMessages]
      .reverse()
      .find((m) => m.role === "user")
      ?.content?.toString()
      .toLowerCase() ?? "";

  const isCheckoutOrTrack = /\b(cart|checkout|preview|confirm|place|buy|track|status|cancel|swap|change|remove|delete|two|three|qty|quantity|ord_|cnf_)\b/.test(
    lastUserText
  );
  const isSearchOnly =
    /\b(find|search|suggest|recommend|show|browse|craving|menu|spicy|mild|veg|jain|biryani|dosa|noodles|breakfast|lunch|dinner|snacks|under|below)\b/.test(
      lastUserText
    ) && !isCheckoutOrTrack;

  const model = pickModel();

  let userCtx = "";
  try {
    const meRes = await fetch(`${TWIGGY_SERVER_URL}/api/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (meRes.ok) {
      const meData = (await meRes.json()) as {
        user?: {
          name: string;
          city: string;
          default_address: string;
          diet: string;
          allergens: string[];
          budget_inr: number;
        };
      };
      if (meData.user) {
        const u = meData.user;
        userCtx = `User: ${u.name} | City: ${u.city} | Addr: ${u.default_address} | Diet: ${u.diet} | Avoid: ${u.allergens.join(",") || "none"} | Budget: ₹${u.budget_inr}`;
      }
    }
    const memRes = await fetch(`${TWIGGY_SERVER_URL}/api/me/memory`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (memRes.ok) {
      const mem = (await memRes.json()) as {
        favorite_restaurants?: Array<{ name: string; order_count: number }>;
      };
      if (mem.favorite_restaurants && mem.favorite_restaurants.length > 0) {
        userCtx += ` | Past favs: ${mem.favorite_restaurants.map((f) => `${f.name}(${f.order_count})`).join(", ")}`;
      }
    }
  } catch {
    // MCP tools still enforce user profile server-side
  }

  const systemPrompt = `You are Twiggy Genie (food ordering via MCP tools).
${userCtx}

Rules:
- ALWAYS use saved City/Addr above; never ask for them unless user changes them.
- If the request is genuinely ambiguous (no dish/cuisine/mood), ask ONE brief clarifying question.
- Support multi-turn cart edits ("make it two", "swap X for less spicy") using update_cart_item / remove_from_cart / add_to_cart.
- Call AT MOST ONE search tool per turn (prefer rag_search for dishes/cravings, search_restaurants for restaurants). Never repeat failing searches—report gaps honestly.
- UI already renders interactive cards for search/cart/order results, so reply in 1-2 short sentences (NO duplicate markdown tables).
- Never invent dishes, prices, ETAs, or order IDs. Respect all tool errors.
- Understand English & Hinglish (bina pyaz=jain, moongfali=peanut, anda=egg, teekha=spicy).
- If user explicitly asks for a dish conflicting with saved diet, do NOT add it; note conflict + Settings & Diet (/profile?tab=settings) AND call rag_search once for diet-safe alternatives.
- Always call preview_order before place_order and wait for confirmation (high_value_confirmed=true required > ₹2,000).`;

  const allTools = {
      rag_search: tool({
        description: "Search dishes by craving (policy-filtered).",
        parameters: z.object({
          query: z.string().min(1),
          city: z.string().optional(),
          max_price: z.number().optional(),
          max_eta_minutes: z.number().int().optional(),
          top_k: z.number().int().min(1).max(5).optional(),
        }),
        execute: async (args) => callMcpTool(token, "rag_search", { ...args, top_k: args.top_k ?? 5 }),
      }),
      search_restaurants: tool({
        description: "Search open restaurants by cuisine, rating, price, veg_only, or ETA.",
        parameters: z.object({
          city: z.string().optional(),
          cuisine: z.string().optional(),
          query: z.string().optional(),
          min_rating: z.number().optional(),
          max_price: z.number().optional(),
          max_eta_minutes: z.number().int().optional(),
          open_only: z.boolean().optional(),
          veg_only: z.boolean().optional(),
          spice_min: z.number().int().min(0).max(5).optional(),
        }),
        execute: async (args) => callMcpTool(token, "search_restaurants", args),
      }),
      get_menu: tool({
        description: "Get menu dishes for a restaurant.",
        parameters: z.object({
          restaurant_id: z.string(),
          max_price: z.number().optional(),
          min_spice: z.number().int().min(0).max(5).optional(),
          max_spice: z.number().int().min(0).max(5).optional(),
          query: z.string().optional(),
        }),
        execute: async (args) => callMcpTool(token, "get_menu", args),
      }),
      add_to_cart: tool({
        description: "Add dish to cart (policy-gated).",
        parameters: z.object({
          dish_id: z.string(),
          quantity: z.number().int().min(1).max(25).default(1),
          mode: z.enum(["add", "set"]).default("add"),
          replace_cart: z.boolean().optional(),
        }),
        execute: async (args) => callMcpTool(token, "add_to_cart", args),
      }),
      update_cart_item: tool({
        description: "Set quantity of a dish in cart (0 removes).",
        parameters: z.object({
          dish_id: z.string(),
          quantity: z.number().int().min(0).max(25),
        }),
        execute: async (args) => callMcpTool(token, "update_cart_item", args),
      }),
      remove_from_cart: tool({
        description: "Remove a dish from cart.",
        parameters: z.object({
          dish_id: z.string(),
        }),
        execute: async (args) => callMcpTool(token, "remove_from_cart", args),
      }),
      view_cart: tool({
        description: "View current cart.",
        parameters: z.object({}),
        execute: async () => callMcpTool(token, "view_cart", {}),
      }),
      preview_order: tool({
        description: "Create confirmation_id for checkout.",
        parameters: z.object({
          delivery_address: z.string().optional(),
          instructions: z.string().optional(),
        }),
        execute: async (args) => callMcpTool(token, "preview_order", args),
      }),
      place_order: tool({
        description: "Place order with confirmation_id.",
        parameters: z.object({
          confirmation_id: z.string(),
          high_value_confirmed: z.boolean().optional(),
        }),
        execute: async (args) => callMcpTool(token, "place_order", args),
      }),
      track_order: tool({
        description: "Track order by order_id.",
        parameters: z.object({
          order_id: z.string(),
        }),
        execute: async (args) => callMcpTool(token, "track_order", args),
      }),
      cancel_order: tool({
        description: "Cancel PLACED/ACCEPTED order.",
        parameters: z.object({
          order_id: z.string(),
          reason: z.string().optional(),
        }),
        execute: async (args) => callMcpTool(token, "cancel_order", args),
      }),
    };

  // Dynamic tool pruning: send only relevant tool schemas per turn (~35-45% fewer prompt tokens)
  const activeTools: ToolSet = isSearchOnly
    ? {
        rag_search: allTools.rag_search,
        search_restaurants: allTools.search_restaurants,
        get_menu: allTools.get_menu,
        add_to_cart: allTools.add_to_cart,
      }
    : isCheckoutOrTrack
      ? {
          add_to_cart: allTools.add_to_cart,
          view_cart: allTools.view_cart,
          update_cart_item: allTools.update_cart_item,
          remove_from_cart: allTools.remove_from_cart,
          preview_order: allTools.preview_order,
          place_order: allTools.place_order,
          track_order: allTools.track_order,
          cancel_order: allTools.cancel_order,
        }
      : allTools;

  const result = streamText({
    model,
    system: systemPrompt,
    messages: recentMessages,
    maxSteps: 3,
    maxTokens: 280,
    tools: activeTools,
    onFinish: ({ usage }) => {
      if (usage) {
        console.log(
          `[genie-telemetry] tools=${Object.keys(activeTools).length} prompt=${usage.promptTokens} completion=${usage.completionTokens} total=${usage.totalTokens}`
        );
      }
    },
  });

  return result.toDataStreamResponse({
    getErrorMessage: (err) => {
      console.error("[genie-chat] streamText error:", err);
      return err instanceof Error ? err.message : "An error occurred while contacting the LLM.";
    },
  });
}
