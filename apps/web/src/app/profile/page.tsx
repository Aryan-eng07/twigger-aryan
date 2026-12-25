"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Suspense } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGEN_OPTIONS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];

interface UserProfile {
  id: string;
  email: string | null;
  name: string;
  city: string;
  default_address: string;
  diet: string;
  allergens: string[];
  budget_inr: number;
}

interface OrderSummary {
  order_id: string;
  status: string;
  restaurant_name: string;
  total_inr: number;
  eta_minutes: number;
  created_at: string;
}

function ProfileContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialTab =
    searchParams.get("tab") === "settings"
      ? "settings"
      : searchParams.get("tab") === "orders"
        ? "orders"
        : "profile";

  const [tab, setTab] = useState<"profile" | "settings" | "orders">(initialTab);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [defaultAddress, setDefaultAddress] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem("twiggy_token");
    if (!token) {
      router.push("/login");
      return;
    }

    fetch(`${API_BASE}/api/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => {
        if (r.status === 401) {
          localStorage.removeItem("twiggy_token");
          localStorage.removeItem("twiggy_user");
          router.push("/login");
          return null;
        }
        return r.json();
      })
      .then((d) => {
        if (!d?.user) return;
        const u = d.user as UserProfile;
        setUser(u);
        setName(u.name);
        setCity(u.city);
        setDefaultAddress(u.default_address);
        setDiet(u.diet);
        setAllergens(u.allergens ?? []);
        setBudget(u.budget_inr);
        localStorage.setItem("twiggy_user", JSON.stringify(u));
      })
      .catch(() => setError("Could not load profile from server."));

    fetch(`${API_BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.orders)) setOrders(d.orders);
      })
      .catch(() => {});
  }, [router]);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    const token = localStorage.getItem("twiggy_token");
    if (!token) return;
    setSaving(true);
    setMessage(null);
    setError(null);

    try {
      const res = await fetch(`${API_BASE}/api/me`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          city,
          default_address: defaultAddress,
          diet,
          allergens,
          budget: Number(budget),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Failed to update profile.");
        return;
      }
      setUser(data.user);
      localStorage.setItem("twiggy_user", JSON.stringify(data.user));
      setMessage("Saved to your account.");
    } catch {
      setError("Could not reach server.");
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    const token = localStorage.getItem("twiggy_token");
    if (token) {
      await fetch(`${API_BASE}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem("twiggy_token");
    localStorage.removeItem("twiggy_user");
    router.push("/login");
  }

  return (
    <main className="max-w-3xl mx-auto p-6">
      <div className="flex items-center justify-between">
        <Link href="/" className="text-sm text-brand-600 hover:underline">
          ← Back to Genie Chat
        </Link>
        <button
          type="button"
          onClick={handleLogout}
          className="text-xs px-3 py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 font-medium"
        >
          Log Out
        </button>
      </div>

      <div className="mt-4 flex items-center gap-4">
        <div className="w-12 h-12 rounded-full bg-brand-600 text-white flex items-center justify-center font-bold text-lg">
          {(user?.name ?? "U").slice(0, 1).toUpperCase()}
        </div>
        <div>
          <h1 className="text-2xl font-bold text-stone-900">{user?.name ?? "Your Account"}</h1>
          <p className="text-xs text-stone-500">
            {user?.email ?? "Eval/Guest session"} • {user?.city} • Diet: {user?.diet}
          </p>
        </div>
      </div>

      <div className="flex gap-2 mt-6 border-b border-stone-200">
        {(
          [
            ["profile", "Profile"],
            ["settings", "Settings & Diet"],
            ["orders", `Orders (${orders.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              setMessage(null);
            }}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition ${
              tab === key
                ? "border-brand-600 text-brand-600"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {message && (
        <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs">
          {message}
        </div>
      )}
      {error && (
        <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
          {error}
        </div>
      )}

      {(tab === "profile" || tab === "settings") && (
        <form
          onSubmit={saveProfile}
          className="mt-6 bg-white rounded-2xl border border-stone-200 p-6 shadow-sm space-y-5"
        >
          {tab === "profile" && (
            <>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">Full Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">Email</label>
                <input
                  disabled
                  value={user?.email ?? ""}
                  className="w-full border border-stone-200 bg-stone-50 text-stone-500 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  Default Delivery Address
                </label>
                <input
                  required
                  value={defaultAddress}
                  onChange={(e) => setDefaultAddress(e.target.value)}
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
            </>
          )}

          {tab === "settings" && (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    Diet Preference
                  </label>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value)}
                    className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                  >
                    <option value="veg">Veg</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    Default Budget (₹)
                  </label>
                  <input
                    type="number"
                    min={50}
                    step={50}
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                    className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-2">
                  Blocked Allergens (strictly enforced by PolicyEngine)
                </label>
                <div className="flex flex-wrap gap-2">
                  {ALLERGEN_OPTIONS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${
                          active
                            ? "bg-red-50 border-red-400 text-red-700"
                            : "bg-white border-stone-300 text-stone-600 hover:border-stone-400"
                        }`}
                      >
                        {active ? "✓ " : ""}
                        {a.replace("_", " ")}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full bg-brand-600 hover:bg-brand-700 text-white py-2.5 rounded-lg text-sm font-medium disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </form>
      )}

      {tab === "orders" && (
        <div className="mt-6 space-y-3">
          {orders.length === 0 ? (
            <div className="bg-white rounded-2xl border border-stone-200 p-8 text-center text-sm text-stone-500">
              No orders yet. Start chatting with Genie to place your first order!
            </div>
          ) : (
            orders.map((o) => (
              <Link
                key={o.order_id}
                href={`/orders/${o.order_id}`}
                className="block bg-white rounded-xl border border-stone-200 p-4 hover:border-brand-500 transition shadow-sm"
              >
                <div className="flex justify-between items-center">
                  <div>
                    <p className="font-semibold text-sm">{o.restaurant_name}</p>
                    <p className="text-xs text-stone-500 mt-0.5">
                      {o.order_id} • {new Date(o.created_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-brand-100 text-brand-700">
                      {o.status}
                    </span>
                    <p className="text-sm font-semibold mt-1">₹{o.total_inr}</p>
                  </div>
                </div>
              </Link>
            ))
          )}
        </div>
      )}
    </main>
  );
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-stone-500">Loading profile...</div>}>
      <ProfileContent />
    </Suspense>
  );
}
