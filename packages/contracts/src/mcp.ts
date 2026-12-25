import { z } from "zod";

export const SearchRestaurantsInputSchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  query: z.string().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_price: z.number().positive().optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  open_only: z.boolean().optional(),
  veg_only: z.boolean().optional(),
  spice_min: z.number().int().min(0).max(5).optional(),
});
export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsInputSchema>;

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().min(1),
  max_price: z.number().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  query: z.string().optional(),
  include_ineligible: z.boolean().optional(),
});
export type GetMenuInput = z.infer<typeof GetMenuInputSchema>;

export const AddToCartInputSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(25).default(1),
  mode: z.enum(["add", "set"]).default("add"),
  replace_cart: z.boolean().optional(),
});
export type AddToCartInput = z.infer<typeof AddToCartInputSchema>;

export const UpdateCartItemInputSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(0).max(25),
});
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemInputSchema>;

export const RemoveFromCartInputSchema = z.object({
  dish_id: z.string().min(1),
});
export type RemoveFromCartInput = z.infer<typeof RemoveFromCartInputSchema>;

export const ViewCartInputSchema = z.object({});
export type ViewCartInput = z.infer<typeof ViewCartInputSchema>;

export const PreviewOrderInputSchema = z.object({
  delivery_address: z.string().min(3).max(300).optional(),
  instructions: z.string().max(300).optional(),
});
export type PreviewOrderInput = z.infer<typeof PreviewOrderInputSchema>;

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().min(1),
  high_value_confirmed: z.boolean().optional(),
  idempotency_key: z.string().min(1).max(128).optional(),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;

export const TrackOrderInputSchema = z.object({
  order_id: z.string().min(1),
});
export type TrackOrderInput = z.infer<typeof TrackOrderInputSchema>;

export const CancelOrderInputSchema = z.object({
  order_id: z.string().min(1),
  reason: z.string().max(300).optional(),
});
export type CancelOrderInput = z.infer<typeof CancelOrderInputSchema>;
