"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const CUISINES = [
  "",
  "South Indian",
  "North Indian",
  "Biryani",
  "Chinese",
  "Street Food",
  "Desserts",
  "Fast Food",
];

interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  open_hours: string;
  distance_km: number;
  eta_minutes: number;
  starting_price_inr: number | null;
  eligible_dish_count: number;
}

interface DishItem {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price_inr: number;
  prep_minutes: number;
  rating: number;
  eligible: boolean;
  note?: string;
}

export default function BrowsePage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [city, setCity] = useState("Bengaluru");
  const [cuisine, setCuisine] = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [maxPrice, setMaxPrice] = useState("");
  const [minRating, setMinRating] = useState("");
  const [maxEta, setMaxEta] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedRest, setSelectedRest] = useState<RestaurantItem | null>(null);
  const [menu, setMenu] = useState<DishItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [toastError, setToastError] = useState<string | null>(null);
  const [cartCount, setCartCount] = useState(0);

  async function refreshCartCount(tok: string) {
    try {
      const r = await fetch(`${API_BASE}/api/cart`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (r.ok) {
        const d = await r.json();
        const cnt = (d.items ?? []).reduce((s: number, i: any) => s + i.quantity, 0);
        setCartCount(cnt);
      }
    } catch {
      // ignore
    }
  }

  async function fetchRestaurants(tok: string) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (city) params.set("city", city);
      if (cuisine) params.set("cuisine", cuisine);
      if (maxPrice) params.set("max_price", maxPrice);
      if (minRating) params.set("min_rating", minRating);
      if (maxEta) params.set("max_eta_minutes", maxEta);
      if (vegOnly) params.set("veg_only", "true");
      if (openOnly) params.set("open_only", "true");

      const r = await fetch(`${API_BASE}/api/restaurants?${params.toString()}`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const d = await r.json();
      setRestaurants(d.restaurants ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const savedToken = localStorage.getItem("twiggy_token");
    if (!savedToken) {
      router.push("/login");
      return;
    }
    setToken(savedToken);
    const savedUser = localStorage.getItem("twiggy_user");
    if (savedUser) {
      const u = JSON.parse(savedUser);
      if (u.city) setCity(u.city);
    }
    void refreshCartCount(savedToken);
  }, [router]);

  useEffect(() => {
    if (token) void fetchRestaurants(token);
  }, [token, city, cuisine, vegOnly, maxPrice, minRating, maxEta, openOnly]);

  async function openMenu(rest: RestaurantItem) {
    if (!token) return;
    setSelectedRest(rest);
    setMenuLoading(true);
    setToastError(null);
    try {
      const r = await fetch(
        `${API_BASE}/api/restaurants/${rest.id}/menu?include_ineligible=true`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const d = await r.json();
      let list: DishItem[] = d.dishes ?? [];
      if (vegOnly) list = list.filter((item) => item.veg_type === "veg");
      if (maxPrice) list = list.filter((item) => item.price_inr <= Number(maxPrice));
      setMenu(list);
    } finally {
      setMenuLoading(false);
    }
  }

  async function addToCart(dish: DishItem) {
    if (!token) return;
    setToast(null);
    setToastError(null);
    const r = await fetch(`${API_BASE}/api/cart/items`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dish_id: dish.id, quantity: 1 }),
    });
    const d = await r.json();
    if (!r.ok) {
      setToastError(d?.error?.message ?? "Could not add item to cart.");
      return;
    }
    setToast(`Added ${dish.name} to cart (Total ₹${d.total_inr}).`);
    await refreshCartCount(token);
  }

  async function quickCheckout() {
    if (!token) return;
    setToastError(null);
    const prevRes = await fetch(`${API_BASE}/api/orders/preview`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const prev = await prevRes.json();
    if (!prevRes.ok) {
      setToastError(prev?.error?.message ?? "Could not preview order.");
      return;
    }
    const ordRes = await fetch(`${API_BASE}/api/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        confirmation_id: prev.confirmation_id,
        high_value_confirmed: Boolean(prev.requires_high_value_confirmation),
      }),
    });
    const ord = await ordRes.json();
    if (!ordRes.ok) {
      setToastError(ord?.error?.message ?? "Could not place order.");
      return;
    }
    router.push(`/orders/${ord.order_id}`);
  }

  return (
    <main className="max-w-6xl mx-auto p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/" className="text-sm text-brand-600 hover:underline">
            ← Back to Genie Chat
          </Link>
          <h1 className="text-2xl font-bold mt-1">Browse Restaurants & Menus</h1>
          <p className="text-xs text-stone-500">
            ETA = dish prep time + haversine distance travel (@ 20 km/h). Closed restaurants cannot take orders.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/profile?tab=orders"
            className="px-3.5 py-2 rounded-xl border border-stone-200 bg-white text-xs font-medium hover:border-brand-500"
          >
            My Orders
          </Link>
          {cartCount > 0 && (
            <button
              type="button"
              onClick={quickCheckout}
              className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
            >
              Checkout ({cartCount}) →
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="mt-5 bg-white border border-stone-200 rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3 items-end shadow-sm">
        <div>
          <label className="block text-[11px] font-medium text-stone-500 mb-1">City</label>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            className="w-full border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs"
          >
            {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-500 mb-1">Cuisine</label>
          <select
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            className="w-full border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs"
          >
            {CUISINES.map((c) => (
              <option key={c} value={c}>
                {c || "All"}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-500 mb-1">Max Price (₹)</label>
          <input
            type="number"
            placeholder="e.g. 300"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            className="w-full border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-500 mb-1">Min Rating</label>
          <input
            type="number"
            step="0.1"
            min="0"
            max="5"
            placeholder="e.g. 4.0"
            value={minRating}
            onChange={(e) => setMinRating(e.target.value)}
            className="w-full border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-stone-500 mb-1">Max ETA (min)</label>
          <input
            type="number"
            placeholder="e.g. 40"
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            className="w-full border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-stone-700 pb-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={vegOnly}
            onChange={(e) => setVegOnly(e.target.checked)}
          />
          Veg only
        </label>
        <label className="flex items-center gap-2 text-xs text-stone-700 pb-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={openOnly}
            onChange={(e) => setOpenOnly(e.target.checked)}
          />
          Open only
        </label>
      </div>

      {toast && (
        <div className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs">
          {toast}
        </div>
      )}
      {toastError && (
        <div className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
          {toastError}
        </div>
      )}

      {/* Restaurant Grid */}
      <div className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {loading && <p className="text-sm text-stone-500 col-span-full">Loading restaurants...</p>}
        {!loading && restaurants.length === 0 && (
          <p className="text-sm text-stone-500 col-span-full">
            No restaurants matched those filters.
          </p>
        )}
        {restaurants.map((r) => (
          <div
            key={r.id}
            className={`bg-white rounded-2xl border p-4 flex flex-col justify-between gap-3 shadow-sm ${
              r.is_open ? "border-stone-200" : "border-red-200 opacity-80"
            }`}
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-sm text-stone-900">{r.name}</h2>
                  <p className="text-xs text-stone-500">
                    {r.cuisine} • {r.id}
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                    r.is_open
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-red-100 text-red-700"
                  }`}
                >
                  {r.is_open ? "OPEN" : "CLOSED"}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 mt-3 text-[11px] text-stone-600">
                <span className="px-2 py-0.5 rounded bg-stone-100 font-medium">{r.rating}★</span>
                <span className="px-2 py-0.5 rounded bg-stone-100">
                  ETA {r.eta_minutes} min ({r.distance_km} km)
                </span>
                <span className="px-2 py-0.5 rounded bg-stone-100">
                  From ₹{r.starting_price_inr ?? "—"}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void openMenu(r)}
              className={`w-full py-2 rounded-xl text-xs font-medium transition ${
                r.is_open
                  ? "bg-brand-600 hover:bg-brand-700 text-white"
                  : "bg-stone-100 text-stone-600 hover:bg-stone-200"
              }`}
            >
              {r.is_open ? "View Menu & Order" : "View Menu (Closed)"}
            </button>
          </div>
        ))}
      </div>

      {/* Menu Modal */}
      {selectedRest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-xl">
            <div className="px-6 py-4 border-b border-stone-200 flex items-start justify-between">
              <div>
                <h2 className="font-bold text-lg">{selectedRest.name}</h2>
                <p className="text-xs text-stone-500">
                  {selectedRest.cuisine} • {selectedRest.rating}★ • {selectedRest.distance_km} km •{" "}
                  {selectedRest.is_open ? "Open" : "CLOSED — cannot accept orders"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRest(null)}
                className="text-stone-500 hover:text-stone-900 px-2 py-1"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-2.5">
              {menuLoading && <p className="text-sm text-stone-500">Loading menu...</p>}
              {!menuLoading &&
                menu.map((d) => (
                  <div
                    key={d.id}
                    className="p-3 rounded-xl border border-stone-200 flex items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-semibold text-stone-900">{d.name}</p>
                      <p className="text-[11px] text-stone-500 mt-0.5">
                        ₹{d.price_inr} • {d.veg_type}
                        {d.jain_friendly ? " (jain)" : ""} • Spice {d.spice_level}/5 • Prep{" "}
                        {d.prep_minutes}m • {d.rating}★
                      </p>
                      {!d.eligible && d.note && (
                        <p className="text-[10px] text-red-600 mt-0.5">{d.note}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={!selectedRest.is_open || !d.eligible}
                      onClick={() => void addToCart(d)}
                      className="px-3.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-medium disabled:bg-stone-200 disabled:text-stone-500 whitespace-nowrap"
                    >
                      {!selectedRest.is_open ? "Closed" : !d.eligible ? "Blocked" : "+ Add"}
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
