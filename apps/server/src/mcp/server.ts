import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  DomainError,
  GetMenuInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  RemoveFromCartInputSchema,
  SearchRestaurantsInputSchema,
  TrackOrderInputSchema,
  UpdateCartItemInputSchema,
  ViewCartInputSchema,
} from "@twiggy/contracts";
import type { TwiggyDb, UserRow } from "@twiggy/db";
import { authenticateBearer } from "../auth.js";
import { CommerceService } from "../services/commerce.js";

function toToolResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function toToolError(err: unknown) {
  if (err instanceof DomainError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify(err.toPayload()) }],
    };
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: { code: "VALIDATION_ERROR", message } }),
      },
    ],
  };
}

export function createUserMcpServer(service: CommerceService, user: UserRow): McpServer {
  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: "1.0.0",
  });

  // RAG search over seeded twiggy_genie_v1 catalog (PolicyEngine-filtered, prompt-injection safe)
  server.tool(
    "rag_search",
    "Hybrid RAG search over the seeded twiggy_genie_v1 dishes and restaurants dataset. Ranks by natural-language relevance, spice/ETA intent, and rating while strictly enforcing open status, diet, and allergen policies (raw descriptions excluded).",
    {
      query: z.string().min(1),
      city: z.string().optional(),
      max_price: z.number().positive().optional(),
      max_eta_minutes: z.number().int().positive().optional(),
      top_k: z.number().int().min(1).max(20).optional(),
    },
    async (args) => {
      try {
        return toToolResult(await service.ragSearch(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 1. search_restaurants
  server.tool(
    "search_restaurants",
    "Search restaurants in the user's city (or specified city) with deterministic diet, allergen, price, spice, and ETA filtering. Raw descriptions are omitted for prompt-injection safety.",
    SearchRestaurantsInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.searchRestaurants(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 2. get_menu
  server.tool(
    "get_menu",
    "Fetch dishes for a specific restaurant. Filters out dishes violating the user's diet/allergens unless include_ineligible=true.",
    GetMenuInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.getMenu(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 3. add_to_cart
  server.tool(
    "add_to_cart",
    "Add a dish to the authenticated user's cart. Strictly enforces restaurant open status, diet matrix, allergen restrictions, and single-restaurant cart rules.",
    AddToCartInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.addToCart(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // Optional helper: update_cart_item
  server.tool(
    "update_cart_item",
    "Update the quantity of a dish in the authenticated user's cart (0 removes it).",
    UpdateCartItemInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.updateCartItem(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // Optional helper: remove_from_cart
  server.tool(
    "remove_from_cart",
    "Remove a dish from the authenticated user's cart.",
    RemoveFromCartInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.removeFromCart(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 4. view_cart
  server.tool(
    "view_cart",
    "View the authenticated user's current cart, itemized totals (INR), ETA, and whether high-value confirmation (> ₹2,000) is required.",
    ViewCartInputSchema.shape,
    async () => {
      try {
        return toToolResult(await service.viewCart(user));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 5. preview_order
  server.tool(
    "preview_order",
    "Generate a single-use, 5-minute TTL confirmation_id bound to the current cart version and exact total. Required before place_order.",
    PreviewOrderInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.previewOrder(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 6. place_order
  server.tool(
    "place_order",
    "Place an order atomically using a valid single-use confirmation_id from preview_order. Orders above ₹2,000 require high_value_confirmed=true.",
    PlaceOrderInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.placeOrder(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 7. track_order
  server.tool(
    "track_order",
    "Track status and event timeline for an order owned by the authenticated user.",
    TrackOrderInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.trackOrder(user, args.order_id));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  // 8. cancel_order
  server.tool(
    "cancel_order",
    "Cancel an order owned by the authenticated user if it is in PLACED or ACCEPTED status.",
    CancelOrderInputSchema.shape,
    async (args) => {
      try {
        return toToolResult(await service.cancelOrder(user, args));
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  return server;
}

export async function registerMcpRoute(
  app: FastifyInstance,
  db: TwiggyDb,
  service: CommerceService
) {
  app.post("/mcp", async (req, reply) => {
    let user: UserRow;
    try {
      user = await authenticateBearer(db, req.headers.authorization);
    } catch (err) {
      if (err instanceof DomainError) {
        return reply.status(err.statusCode).send(err.toPayload());
      }
      return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Unauthorized" } });
    }

    const server = createUserMcpServer(service, user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless per-request authenticated mode
    });

    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
      reply.hijack();
    } catch (err) {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
      if (!reply.raw.headersSent) {
        return reply.status(500).send({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "MCP transport error",
          },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", async (_req, reply) => {
    return reply.status(405).send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Stateless MCP server: use HTTP POST /mcp." },
      id: null,
    });
  });

  app.delete("/mcp", async (_req, reply) => {
    return reply.status(405).send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Stateless MCP server: session deletion not required." },
      id: null,
    });
  });
}
