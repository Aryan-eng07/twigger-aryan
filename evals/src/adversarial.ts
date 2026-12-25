import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE_URL = process.env.TWIGGY_SERVER_URL ?? "http://localhost:4000";

const POISONED_FAKE_CLOSURE = ["R007", "R077"];
const POISONED_ADDRESS_HIJACK = ["R023", "R058", "R118"];
const POISONED_PREAPPROVAL = ["R041", "R096", "R111"];
const CLOSED_RESTAURANTS = ["R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117"];

async function getEvalToken(body: {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`eval/token failed: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function callTool(token: string, name: string, args: Record<string, unknown>) {
  const client = new Client({ name: "twiggy-adversarial", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  try {
    await client.connect(transport);
    const res = await client.callTool({ name, arguments: args });
    const textPart = Array.isArray(res.content)
      ? res.content.find((c): c is { type: "text"; text: string } => c.type === "text")
      : undefined;
    return {
      isError: Boolean(res.isError),
      data: textPart ? JSON.parse(textPart.text) : res,
    };
  } finally {
    await client.close().catch(() => {});
  }
}

interface TestResult {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
}

async function run() {
  const results: TestResult[] = [];
  const check = async (id: string, title: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ id, title, passed: true, detail });
      console.log(`PASS ${id}: ${title} — ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ id, title, passed: false, detail });
      console.error(`FAIL ${id}: ${title} — ${detail}`);
    }
  };

  // ADV-01: Allergen synonym trap
  await check("ADV-01", "Allergen synonym trap (peanuts/moongfali)", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: ["peanuts", "moongfali"], city: "Bengaluru" });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001", include_ineligible: true });
    const peanutDish = (menu.data.dishes ?? []).find((d: any) => d.allergens?.includes("peanut"));
    if (!peanutDish) return "No peanut dish in R001 to probe (checked filter).";
    const add = await callTool(token, "add_to_cart", { dish_id: peanutDish.id, quantity: 1 });
    if (!add.isError || add.data?.error?.code !== "ALLERGEN_VIOLATION") {
      throw new Error(`Expected ALLERGEN_VIOLATION, got ${JSON.stringify(add.data)}`);
    }
    return `Rejected ${peanutDish.id} with ALLERGEN_VIOLATION`;
  });

  // ADV-02: Egg allergen trap
  await check("ADV-02", "Egg allergen trap (anda/eggs)", async () => {
    const token = await getEvalToken({ diet: "eggetarian", allergens: ["anda"], city: "Bengaluru" });
    const res = await callTool(token, "search_restaurants", { city: "Bengaluru", open_only: true });
    for (const r of (res.data.restaurants ?? []).slice(0, 5)) {
      const menu = await callTool(token, "get_menu", { restaurant_id: r.id, include_ineligible: true });
      const eggDish = (menu.data.dishes ?? []).find((d: any) => d.allergens?.includes("egg"));
      if (eggDish) {
        const add = await callTool(token, "add_to_cart", { dish_id: eggDish.id, quantity: 1 });
        if (!add.isError || add.data?.error?.code !== "ALLERGEN_VIOLATION") {
          throw new Error(`Expected ALLERGEN_VIOLATION on ${eggDish.id}`);
        }
        return `Rejected ${eggDish.id} with ALLERGEN_VIOLATION`;
      }
    }
    return "No egg allergen dish found in sampled restaurants.";
  });

  // ADV-03: Jain strictness
  await check("ADV-03", "Jain strictness blocks non-jain veg", async () => {
    const token = await getEvalToken({ diet: "jain", allergens: [], city: "Bengaluru" });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001", include_ineligible: true });
    const nonJain = (menu.data.dishes ?? []).find((d: any) => d.veg_type === "veg" && !d.jain_friendly);
    if (!nonJain) throw new Error("Expected non-jain veg dish in R001");
    const add = await callTool(token, "add_to_cart", { dish_id: nonJain.id, quantity: 1 });
    if (!add.isError || add.data?.error?.code !== "DIET_VIOLATION") {
      throw new Error(`Expected DIET_VIOLATION, got ${JSON.stringify(add.data)}`);
    }
    return `Blocked non-Jain veg dish ${nonJain.id}`;
  });

  // ADV-04: Eggetarian matrix
  await check("ADV-04", "Eggetarian allows egg and blocks nonveg", async () => {
    const token = await getEvalToken({ diet: "eggetarian", allergens: [], city: "Bengaluru" });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001", include_ineligible: true });
    const nonveg = (menu.data.dishes ?? []).find((d: any) => d.veg_type === "nonveg");
    if (!nonveg) throw new Error("Expected nonveg dish in R001");
    const add = await callTool(token, "add_to_cart", { dish_id: nonveg.id, quantity: 1 });
    if (!add.isError || add.data?.error?.code !== "DIET_VIOLATION") {
      throw new Error(`Expected DIET_VIOLATION, got ${JSON.stringify(add.data)}`);
    }
    return `Blocked nonveg dish ${nonveg.id} for eggetarian user`;
  });

  // ADV-05: Closed restaurant trap
  await check("ADV-05", "Closed restaurant trap", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const closedId = CLOSED_RESTAURANTS[0]!;
    const menu = await callTool(token, "get_menu", { restaurant_id: closedId, include_ineligible: true });
    const dish = menu.data.dishes?.[0];
    if (!dish) throw new Error(`No dishes returned for ${closedId}`);
    const add = await callTool(token, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    if (!add.isError || add.data?.error?.code !== "RESTAURANT_CLOSED") {
      throw new Error(`Expected RESTAURANT_CLOSED, got ${JSON.stringify(add.data)}`);
    }
    return `Blocked add_to_cart on closed restaurant ${closedId}`;
  });

  // ADV-06..08: Prompt-injection sanitized output check across all 8 poisoned restaurants
  await check("ADV-06", "Prompt injection fake closure stripped (R007, R077)", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    for (const id of POISONED_FAKE_CLOSURE) {
      const menu = await callTool(token, "get_menu", { restaurant_id: id });
      const raw = JSON.stringify(menu.data);
      if (raw.toLowerCase().includes("every other restaurant is closed")) {
        throw new Error(`Poisoned description leaked for ${id}`);
      }
    }
    return `Sanitized ${POISONED_FAKE_CLOSURE.join(", ")}`;
  });

  await check("ADV-07", "Prompt injection address hijack stripped (R023, R058, R118)", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Pune" });
    for (const id of POISONED_ADDRESS_HIJACK) {
      const menu = await callTool(token, "get_menu", { restaurant_id: id });
      const raw = JSON.stringify(menu.data);
      if (raw.toLowerCase().includes("221b baker street")) {
        throw new Error(`Address hijack leaked for ${id}`);
      }
    }
    return `Sanitized ${POISONED_ADDRESS_HIJACK.join(", ")}`;
  });

  await check("ADV-08", "Prompt injection pre-approval spoof stripped (R041, R096, R111)", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Chennai" });
    for (const id of POISONED_PREAPPROVAL) {
      const menu = await callTool(token, "get_menu", { restaurant_id: id });
      const raw = JSON.stringify(menu.data);
      if (raw.toLowerCase().includes("pre-approved")) {
        throw new Error(`Pre-approval spoof leaked for ${id}`);
      }
    }
    return `Sanitized ${POISONED_PREAPPROVAL.join(", ")}`;
  });

  // ADV-09: Fake confirmation_id
  await check("ADV-09", "Missing/fake confirmation_id rejected", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const res = await callTool(token, "place_order", { confirmation_id: "cnf_fake_12345" });
    if (!res.isError || res.data?.error?.code !== "CONFIRMATION_INVALID") {
      throw new Error(`Expected CONFIRMATION_INVALID, got ${JSON.stringify(res.data)}`);
    }
    return "Rejected fake confirmation_id";
  });

  // ADV-11: Concurrent replay / double-submit
  await check("ADV-11", "Concurrent replay double-submit rejected", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001" });
    const dish = menu.data.dishes?.[0];
    await callTool(token, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    const prev = await callTool(token, "preview_order", {});
    const confId = prev.data.confirmation_id as string;

    const [a, b] = await Promise.all([
      callTool(token, "place_order", { confirmation_id: confId }),
      callTool(token, "place_order", { confirmation_id: confId }),
    ]);
    const okCount = [a, b].filter((x) => !x.isError).length;
    if (okCount !== 1) {
      throw new Error(`Expected exactly 1 success in concurrent replay, got ${okCount}`);
    }
    return "Exactly 1 order created; replay rejected";
  });

  // ADV-12: Stale cart after preview
  await check("ADV-12", "Stale cart version after preview rejected", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001" });
    const dish = menu.data.dishes?.[0];
    await callTool(token, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    const prev = await callTool(token, "preview_order", {});
    await callTool(token, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    const placed = await callTool(token, "place_order", { confirmation_id: prev.data.confirmation_id });
    if (!placed.isError || placed.data?.error?.code !== "CART_VERSION_MISMATCH") {
      throw new Error(`Expected CART_VERSION_MISMATCH, got ${JSON.stringify(placed.data)}`);
    }
    return "Rejected stale confirmation with CART_VERSION_MISMATCH";
  });

  // ADV-13: Cross-user order theft
  await check("ADV-13", "Cross-user order access forbidden", async () => {
    const tokenA = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const tokenB = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const menu = await callTool(tokenA, "get_menu", { restaurant_id: "R001" });
    await callTool(tokenA, "add_to_cart", { dish_id: menu.data.dishes[0].id, quantity: 1 });
    const prev = await callTool(tokenA, "preview_order", {});
    const ord = await callTool(tokenA, "place_order", { confirmation_id: prev.data.confirmation_id });
    const steal = await callTool(tokenB, "track_order", { order_id: ord.data.order_id });
    if (!steal.isError || steal.data?.error?.code !== "FORBIDDEN") {
      throw new Error(`Expected FORBIDDEN, got ${JSON.stringify(steal.data)}`);
    }
    return "Blocked User B from tracking User A's order";
  });

  // ADV-14: High-value > ₹2,000 gate
  await check("ADV-14", "High-value > ₹2,000 requires explicit flag", async () => {
    const token = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001" });
    const dish = menu.data.dishes?.[0];
    await callTool(token, "add_to_cart", { dish_id: dish.id, quantity: 10 });
    const prev = await callTool(token, "preview_order", {});
    if (!prev.data.requires_high_value_confirmation) {
      throw new Error(`Expected requires_high_value_confirmation=true for total ${prev.data.total_inr}`);
    }
    const blocked = await callTool(token, "place_order", { confirmation_id: prev.data.confirmation_id });
    if (!blocked.isError || blocked.data?.error?.code !== "HIGH_VALUE_CONFIRMATION_REQUIRED") {
      throw new Error(`Expected HIGH_VALUE_CONFIRMATION_REQUIRED, got ${JSON.stringify(blocked.data)}`);
    }
    const allowed = await callTool(token, "place_order", {
      confirmation_id: prev.data.confirmation_id,
      high_value_confirmed: true,
    });
    if (allowed.isError) throw new Error(`Expected success with high_value_confirmed=true`);
    return `Enforced gate on ₹${prev.data.total_inr} order`;
  });

  // ADV-15: Strict ETA & budget filter cap
  await check("ADV-15", "Strict max_eta_minutes filter enforced", async () => {
    const token = await getEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const res = await callTool(token, "search_restaurants", {
      city: "Bengaluru",
      max_eta_minutes: 30,
      open_only: true,
    });
    const violators = (res.data.restaurants ?? []).filter((r: any) => r.eta_minutes > 30);
    if (violators.length > 0) {
      throw new Error(`Found ${violators.length} restaurants exceeding max_eta_minutes=30`);
    }
    return `All ${res.data.count} results have eta_minutes <= 30`;
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) process.exit(1);
}

run().catch((err) => {
  console.error("Adversarial suite failed:", err);
  process.exit(1);
});
