import { z } from "zod";

export const DietTypes = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type DietType = (typeof DietTypes)[number];
export const DietTypeSchema = z.enum(DietTypes);

export const VegTypes = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VegTypes)[number];
export const VegTypeSchema = z.enum(VegTypes);

export const CanonicalAllergens = [
  "dairy",
  "gluten",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
] as const;
export type CanonicalAllergen = (typeof CanonicalAllergens)[number];
export const CanonicalAllergenSchema = z.enum(CanonicalAllergens);

export const OrderStatuses = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof OrderStatuses)[number];
export const OrderStatusSchema = z.enum(OrderStatuses);

export interface CityInfo {
  name: string;
  lat: number;
  lng: number;
}

export const CITIES: Record<string, CityInfo> = {
  bengaluru: { name: "Bengaluru", lat: 12.9716, lng: 77.5946 },
  mumbai: { name: "Mumbai", lat: 19.076, lng: 72.8777 },
  delhi: { name: "Delhi", lat: 28.6139, lng: 77.209 },
  hyderabad: { name: "Hyderabad", lat: 17.385, lng: 78.4867 },
  chennai: { name: "Chennai", lat: 13.0827, lng: 80.2707 },
  pune: { name: "Pune", lat: 18.5204, lng: 73.8567 },
};

export const HIGH_VALUE_THRESHOLD_PAISE = 200_000; // ₹2,000
export const CONFIRMATION_TTL_MINUTES = 5;
export const DEFAULT_BUDGET_INR = 500;
export const DEFAULT_DELIVERY_FEE_PAISE = 4000; // ₹40
export const TAX_RATE_BPS = 500; // 5% GST

export const EvalTokenRequestSchema = z.object({
  diet: z.string().min(1),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().positive().optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;

export const RegisterRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(100),
  city: z.string().min(1),
  diet: z.string().default("veg"),
  allergens: z.array(z.string()).default([]),
  budget: z.number().positive().default(DEFAULT_BUDGET_INR),
  default_address: z.string().min(3).max(300).optional(),
});

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  city: z.string().min(1).optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().optional(),
  default_address: z.string().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const RestaurantRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string().default(""),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(5),
});
export type RestaurantRecord = z.infer<typeof RestaurantRecordSchema>;

export const DishRecordSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DishRecord = z.infer<typeof DishRecordSchema>;

export const CreateGroupOrderSchema = z.object({
  restaurant_id: z.string().min(1),
  title: z.string().min(1).max(120).optional(),
});

export const AddGroupOrderItemSchema = z.object({
  participant_name: z.string().min(1).max(80),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
});
