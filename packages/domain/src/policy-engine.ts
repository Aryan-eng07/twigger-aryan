import {
  DomainError,
  type CanonicalAllergen,
  type DietType,
  type PolicyErrorCode,
  type VegType,
} from "@twiggy/contracts";
import { normalizeAllergens, normalizeDiet } from "./normalizers.js";

export interface PolicyUser {
  id: string;
  diet: DietType | string;
  allergens: readonly string[];
}

export interface PolicyRestaurant {
  id: string;
  name: string;
  isOpen: boolean;
}

export interface PolicyDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType | string;
  jainFriendly: boolean;
  allergens: readonly string[];
  isAvailable?: boolean;
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: PolicyErrorCode[];
  messages: string[];
  conflictingAllergens: CanonicalAllergen[];
}

export function isDietCompatible(userDiet: DietType, dishVegType: string, jainFriendly: boolean): boolean {
  const vegType = dishVegType.trim().toLowerCase();
  switch (userDiet) {
    case "veg":
      return vegType === "veg";
    case "jain":
      return vegType === "veg" && jainFriendly === true;
    case "eggetarian":
      return vegType === "veg" || vegType === "egg";
    case "nonveg":
      return vegType === "veg" || vegType === "egg" || vegType === "nonveg";
    default:
      return false;
  }
}

export function checkDishEligibility(
  user: PolicyUser,
  restaurant: PolicyRestaurant,
  dish: PolicyDish
): EligibilityResult {
  const reasons: PolicyErrorCode[] = [];
  const messages: string[] = [];
  const userDiet = normalizeDiet(user.diet);
  const userAllergens = new Set(normalizeAllergens(user.allergens));
  const dishAllergens = normalizeAllergens(dish.allergens);

  if (!restaurant.isOpen) {
    reasons.push("RESTAURANT_CLOSED");
    messages.push(`Restaurant '${restaurant.name}' (${restaurant.id}) is currently closed.`);
  }

  if (dish.isAvailable === false) {
    reasons.push("DISH_UNAVAILABLE");
    messages.push(`Dish '${dish.name}' (${dish.id}) is currently unavailable.`);
  }

  if (!isDietCompatible(userDiet, dish.vegType, dish.jainFriendly)) {
    reasons.push("DIET_VIOLATION");
    messages.push(
      `Dish '${dish.name}' (veg_type=${dish.vegType}, jain_friendly=${dish.jainFriendly}) violates user diet '${userDiet}'.`
    );
  }

  const conflictingAllergens = dishAllergens.filter((a) => userAllergens.has(a));
  if (conflictingAllergens.length > 0) {
    reasons.push("ALLERGEN_VIOLATION");
    messages.push(
      `Dish '${dish.name}' contains restricted allergen(s): ${conflictingAllergens.join(", ")}.`
    );
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    messages,
    conflictingAllergens,
  };
}

export function assertCanAddToCart(
  user: PolicyUser,
  restaurant: PolicyRestaurant,
  dish: PolicyDish,
  currentCartRestaurantId: string | null,
  replaceCart = false
): void {
  const check = checkDishEligibility(user, restaurant, dish);
  if (!check.eligible) {
    const primary = check.reasons[0]!;
    throw new DomainError(primary, check.messages.join(" "), 400, {
      reasons: check.reasons,
      dish_id: dish.id,
      restaurant_id: restaurant.id,
      conflicting_allergens: check.conflictingAllergens,
    });
  }

  if (
    currentCartRestaurantId &&
    currentCartRestaurantId !== restaurant.id &&
    !replaceCart
  ) {
    throw new DomainError(
      "CROSS_RESTAURANT_CONFLICT",
      `Your cart currently contains items from restaurant '${currentCartRestaurantId}'. Clear or pass replace_cart=true to switch to '${restaurant.id}'.`,
      409,
      {
        current_restaurant_id: currentCartRestaurantId,
        requested_restaurant_id: restaurant.id,
      }
    );
  }
}

export interface SafeRestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/**
 * Strips raw_description completely so prompt-injection payloads stored in
 * dataset descriptions (e.g. R007, R023, R041, R058, R077, R096, R111, R118)
 * are never exposed to the LLM or MCP caller.
 */
export function sanitizeRestaurantForLLM(r: {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}): SafeRestaurantView {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.openHours,
    is_open: r.isOpen,
    price_band: r.priceBand,
  };
}
