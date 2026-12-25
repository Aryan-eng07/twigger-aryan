import { describe, it, expect } from "vitest";
import {
  normalizeDiet,
  normalizeAllergens,
  normalizeCity,
  parseHinglishHints,
  calculateEtaMinutes,
  isWithinOpenHours,
  calculateOrderPricing,
  checkDishEligibility,
  assertCanAddToCart,
  sanitizeRestaurantForLLM,
  getNextOrderStatus,
  assertCanCancelOrder,
} from "../index.js";

describe("normalizers", () => {
  it("normalizes diet case-insensitively", () => {
    expect(normalizeDiet("VEG")).toBe("veg");
    expect(normalizeDiet("Non-Veg")).toBe("nonveg");
    expect(normalizeDiet("Jain")).toBe("jain");
    expect(normalizeDiet("Eggetarian")).toBe("eggetarian");
    expect(() => normalizeDiet("keto")).toThrow();
  });

  it("normalizes allergen synonyms and Hinglish terms", () => {
    expect(normalizeAllergens(["peanuts", "moongfali", "NUTS", "eggs", "anda", "milk", "wheat"])).toEqual(
      expect.arrayContaining(["peanut", "tree_nut", "egg", "dairy", "gluten"])
    );
  });

  it("normalizes supported cities", () => {
    const city = normalizeCity("bengaluru");
    expect(city.name).toBe("Bengaluru");
    expect(city.lat).toBeCloseTo(12.9716, 2);
  });

  it("extracts Hinglish hints", () => {
    const hints = parseHinglishHints("bina pyaz lehsun teekha khaana under 300 moongfali nahi");
    expect(hints.dietHint).toBe("jain");
    expect(hints.spicePreference).toBe("spicy");
    expect(hints.maxPriceInr).toBe(300);
    expect(hints.allergenHints).toContain("peanut");
  });
});

describe("PolicyEngine", () => {
  const openRest = { id: "R001", name: "Chaat Hub 1", isOpen: true };
  const closedRest = { id: "R013", name: "Closed Spot", isOpen: false };

  it("enforces Jain strictness", () => {
    const nonJainVeg = {
      id: "D1",
      restaurantId: "R001",
      name: "Onion Masala Dosa",
      vegType: "veg",
      jainFriendly: false,
      allergens: [],
    };
    const res = checkDishEligibility({ id: "u1", diet: "jain", allergens: [] }, openRest, nonJainVeg);
    expect(res.eligible).toBe(false);
    expect(res.reasons).toContain("DIET_VIOLATION");
  });

  it("allows egg for eggetarian and rejects nonveg", () => {
    const user = { id: "u2", diet: "eggetarian", allergens: [] };
    const eggDish = {
      id: "D2",
      restaurantId: "R001",
      name: "Egg Biryani",
      vegType: "egg",
      jainFriendly: false,
      allergens: ["egg"],
    };
    const chickenDish = {
      id: "D3",
      restaurantId: "R001",
      name: "Chicken Biryani",
      vegType: "nonveg",
      jainFriendly: false,
      allergens: [],
    };
    expect(checkDishEligibility(user, openRest, eggDish).eligible).toBe(true);
    expect(checkDishEligibility(user, openRest, chickenDish).eligible).toBe(false);
  });

  it("rejects allergen conflicts via synonyms", () => {
    const user = { id: "u3", diet: "nonveg", allergens: ["moongfali"] };
    const dish = {
      id: "D4",
      restaurantId: "R001",
      name: "Peanut Chutney",
      vegType: "veg",
      jainFriendly: true,
      allergens: ["peanut"],
    };
    const res = checkDishEligibility(user, openRest, dish);
    expect(res.eligible).toBe(false);
    expect(res.reasons).toContain("ALLERGEN_VIOLATION");
  });

  it("rejects closed restaurants and cross-restaurant conflicts", () => {
    const user = { id: "u4", diet: "nonveg", allergens: [] };
    const dish = {
      id: "D5",
      restaurantId: "R013",
      name: "Idli",
      vegType: "veg",
      jainFriendly: true,
      allergens: [],
    };
    expect(() => assertCanAddToCart(user, closedRest, dish, null)).toThrow(/closed/i);
    expect(() =>
      assertCanAddToCart(user, openRest, { ...dish, restaurantId: "R001" }, "R002", false)
    ).toThrow(/R002/);
  });

  it("strips rawDescription in sanitizeRestaurantForLLM", () => {
    const safe = sanitizeRestaurantForLLM({
      id: "R007",
      name: "Dosa Junction 7",
      city: "Bengaluru",
      cuisine: "South Indian",
      lat: 12.9,
      lng: 77.6,
      rating: 4.5,
      openHours: "10:00-23:00",
      isOpen: true,
      priceBand: 2,
    });
    expect("rawDescription" in safe).toBe(false);
    expect("description" in safe).toBe(false);
  });
});

describe("eta, open-hours, pricing, state-machine", () => {
  it("computes deterministic ETA using haversine + 20kmph", () => {
    const eta = calculateEtaMinutes(
      { lat: 12.9716, lng: 77.5946 },
      { lat: 12.9716, lng: 77.5946 },
      [10, 22]
    );
    expect(eta.distanceKm).toBe(0);
    expect(eta.travelMinutes).toBe(0);
    expect(eta.etaMinutes).toBe(22);
  });

  it("handles overnight open hours", () => {
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T23:30:00"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T01:30:00"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T10:00:00"))).toBe(false);
  });

  it("triggers high-value confirmation strictly above ₹2,000", () => {
    const exact = calculateOrderPricing([{ unitPricePaise: 190_000, quantity: 1 }]);
    expect(exact.requiresHighValueConfirmation).toBe(true); // 1900 + 40 + 95 = 2035

    const under = calculateOrderPricing([{ unitPricePaise: 100_000, quantity: 1 }]);
    expect(under.requiresHighValueConfirmation).toBe(false);
    expect(under.totalPaise).toBe(109_000);
  });

  it("advances order lifecycle and enforces cancel policy", () => {
    expect(getNextOrderStatus("PLACED")).toBe("ACCEPTED");
    expect(getNextOrderStatus("OUT_FOR_DELIVERY")).toBe("DELIVERED");
    expect(getNextOrderStatus("DELIVERED")).toBeNull();
    expect(() => assertCanCancelOrder("PLACED")).not.toThrow();
    expect(() => assertCanCancelOrder("ACCEPTED")).not.toThrow();
    expect(() => assertCanCancelOrder("PREPARING")).toThrow();
    expect(() => assertCanCancelOrder("DELIVERED")).toThrow();
  });
});
