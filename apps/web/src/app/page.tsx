"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChatMarkdown, ToolCards } from "@/components/chat-ui";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

interface UserProfile {
  id: string;
  name: string;
  city: string;
  diet: string;
  allergens: string[];
  budget_inr: number;
}

function getIstMealPeriod(): string {
  const istHour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hour12: false,
    }).format(new Date())
  );
  if (istHour < 11) return "Breakfast";
  if (istHour < 16) return "Lunch";
  if (istHour < 19) return "Snacks";
  return "Dinner";
}

interface CartSummary {
  cart_id: string;
  restaurant: { id: string; name: string } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  subtotal_inr: number;
  delivery_fee_inr: number;
  tax_inr: number;
  total_inr: number;
  eta_minutes: number | null;
  requires_high_value_confirmation: boolean;
}

export default function GenieHomePage() {
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [mealPeriod, setMealPeriod] = useState("Dinner");
  const [weatherNote, setWeatherNote] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [usualHint, setUsualHint] = useState<string | null>(null);

  async function refreshCart(authToken: string) {
    try {
      const res = await fetch(`${API_BASE}/api/cart`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) setCart(await res.json());
    } catch {
      // ignore transient errors
    }
  }

  async function updateCartQty(dishId: string, quantity: number) {
    if (!token) return;
    const res = await fetch(`${API_BASE}/api/cart/items/${dishId}`, {
      method: quantity <= 0 ? "DELETE" : "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(quantity > 0 ? { "Content-Type": "application/json" } : {}),
      },
      ...(quantity > 0 ? { body: JSON.stringify({ quantity }) } : {}),
    });
    if (res.ok) setCart(await res.json());
  }

  useEffect(() => {
    setMealPeriod(getIstMealPeriod());
    const savedToken = localStorage.getItem("twiggy_token");
    const savedUser = localStorage.getItem("twiggy_user");
    if (savedToken) {
      setToken(savedToken);
      void refreshCart(savedToken);
      // G2: Fetch preference memory from past orders
      fetch(`${API_BASE}/api/me/memory`, {
        headers: { Authorization: `Bearer ${savedToken}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const fav = d?.favorite_restaurants?.[0]?.name;
          if (fav) setUsualHint(`Your usual from ${fav}?`);
        })
        .catch(() => {});
      // Sync latest profile from PostgreSQL
      fetch(`${API_BASE}/api/me`, {
        headers: { Authorization: `Bearer ${savedToken}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.user) {
            setUser(d.user);
            localStorage.setItem("twiggy_user", JSON.stringify(d.user));
          }
        })
        .catch(() => {});
    }
    if (savedUser) {
      const parsed = JSON.parse(savedUser) as UserProfile;
      setUser(parsed);
      // Optional Open-Meteo weather hint (graceful fallback)
      fetch(
        "https://api.open-meteo.com/v1/forecast?latitude=12.97&longitude=77.59&current_weather=true"
      )
        .then((r) => r.json())
        .then((d) => {
          const temp = d?.current_weather?.temperature;
          if (typeof temp === "number") {
            setWeatherNote(`${temp}°C outside`);
          }
        })
        .catch(() => {});
    }

    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  async function handleLogout() {
    if (token) {
      await fetch(`${API_BASE}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem("twiggy_token");
    localStorage.removeItem("twiggy_user");
    setToken(null);
    setUser(null);
    setMenuOpen(false);
    router.push("/login");
  }

  const { messages, input, handleInputChange, handleSubmit, append, isLoading, error } = useChat({
    api: "/api/chat",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    onFinish: (msg) => {
      if (token) void refreshCart(token);
      if (speakReplies && typeof window !== "undefined" && "speechSynthesis" in window && msg.content) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(msg.content);
        utter.lang = "en-IN";
        window.speechSynthesis.speak(utter);
      }
    },
  });

  const cartItemCount = cart?.items?.reduce((sum, i) => sum + i.quantity, 0) ?? 0;

  function startVoiceInput() {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
    if (!SpeechRec) return;
    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript;
      if (transcript) {
        void append({ role: "user", content: transcript });
      }
    };
    rec.start();
  }

  const suggestionChips = [
    ...(usualHint ? [usualHint] : []),
    `Find top-rated ${mealPeriod.toLowerCase()} options under ₹300`,
    "Bina pyaz lehsun Jain food dikhao under ₹400",
    "Teekha biryani near me within 35 mins",
    "Show my current cart",
  ];

  if (!token) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-4xl font-bold text-brand-600">Twiggy Genie</h1>
        <p className="text-stone-600 mt-3 max-w-md">
          Conversational AI food ordering backed by deterministic dietary, allergen, and
          transactional order-confirmation guarantees via Remote MCP.
        </p>
        <Link
          href="/login"
          className="mt-6 px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-medium text-sm"
        >
          Sign In to Start Ordering
        </Link>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col max-w-4xl mx-auto">
      <header className="flex items-center justify-between px-6 py-4 border-b border-stone-200 bg-white">
        <div>
          <h1 className="text-xl font-bold text-brand-600">Twiggy Genie</h1>
          <p className="text-xs text-stone-500">
            {user?.city} • Diet: <span className="font-medium">{user?.diet}</span>
            {user?.allergens?.length ? ` • Avoid: ${user.allergens.join(", ")}` : ""}
            {weatherNote ? ` • ${weatherNote}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/browse"
            className="hidden sm:inline-flex items-center px-3 py-1.5 rounded-full border border-stone-200 hover:border-brand-500 bg-white text-xs font-medium text-stone-700 transition"
          >
            Browse
          </Link>

          <button
            type="button"
            onClick={() => {
              if (token) void refreshCart(token);
              setCartOpen(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-stone-200 hover:border-brand-500 bg-white text-xs font-medium text-stone-800 transition"
          >
            <span>Cart</span>
            <span className="px-1.5 py-0.5 rounded-full bg-brand-600 text-white text-[10px] font-bold">
              {cartItemCount}
            </span>
          </button>

          <Link
            href="/profile?tab=orders"
            className="hidden sm:inline-flex items-center px-3 py-1.5 rounded-full border border-stone-200 hover:border-brand-500 bg-white text-xs font-medium text-stone-700 transition"
          >
            Orders
          </Link>

          <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-full border border-stone-200 hover:border-brand-500 bg-white transition"
          >
            <span className="w-7 h-7 rounded-full bg-brand-600 text-white text-xs font-bold flex items-center justify-center">
              {(user?.name ?? "U").slice(0, 1).toUpperCase()}
            </span>
            <span className="text-xs font-medium text-stone-800 max-w-[120px] truncate">
              {user?.name ?? "Account"}
            </span>
            <span className="text-[10px] text-stone-400">▾</span>
          </button>

          {menuOpen && (
            <div className="absolute right-0 mt-2 w-52 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5 z-50 text-sm">
              <div className="px-3.5 py-2 border-b border-stone-100">
                <p className="font-semibold text-xs text-stone-900 truncate">{user?.name}</p>
                <p className="text-[11px] text-stone-500 truncate">
                  {user?.city} • {user?.diet} • ₹{user?.budget_inr}
                </p>
              </div>
              <Link
                href="/profile"
                onClick={() => setMenuOpen(false)}
                className="block px-3.5 py-2 text-xs text-stone-700 hover:bg-stone-50"
              >
                Profile
              </Link>
              <Link
                href="/profile?tab=settings"
                onClick={() => setMenuOpen(false)}
                className="block px-3.5 py-2 text-xs text-stone-700 hover:bg-stone-50"
              >
                Settings & Diet
              </Link>
              <Link
                href="/profile?tab=orders"
                onClick={() => setMenuOpen(false)}
                className="block px-3.5 py-2 text-xs text-stone-700 hover:bg-stone-50"
              >
                My Orders
              </Link>
              <Link
                href="/login"
                onClick={() => setMenuOpen(false)}
                className="block px-3.5 py-2 text-xs text-stone-700 hover:bg-stone-50"
              >
                Switch Account
              </Link>
              <div className="my-1 border-t border-stone-100" />
              <button
                type="button"
                onClick={handleLogout}
                className="w-full text-left px-3.5 py-2 text-xs text-red-600 hover:bg-red-50 font-medium"
              >
                Log Out
              </button>
            </div>
          )}
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-6 space-y-4">
        {messages.length === 0 && (
          <div className="text-center py-12">
            <h2 className="text-lg font-semibold text-stone-800">
              Happy {mealPeriod}, {user?.name ?? "there"}!
            </h2>
            <p className="text-sm text-stone-500 mt-1">
              Ask in English or Hinglish. All diet & allergen rules are enforced server-side.
            </p>
            <div className="flex flex-wrap justify-center gap-2 mt-6">
              {suggestionChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => void append({ role: "user", content: chip })}
                  className="px-3.5 py-2 text-xs bg-white border border-stone-200 hover:border-brand-500 rounded-full text-stone-700 shadow-sm transition"
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm shadow-sm ${
                m.role === "user"
                  ? "bg-brand-600 text-white whitespace-pre-wrap"
                  : "bg-white border border-stone-200 text-stone-800"
              }`}
            >
              {m.role === "assistant" ? (
                <ChatMarkdown content={m.content} />
              ) : (
                m.content
              )}
              {m.toolInvocations && m.toolInvocations.length > 0 && (
                <ToolCards
                  invocations={m.toolInvocations}
                  onQuickPrompt={(prompt) => void append({ role: "user", content: prompt })}
                />
              )}
            </div>
          </div>
        ))}

        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
            Error: {error.message}
          </div>
        )}
      </main>

      <form
        onSubmit={handleSubmit}
        className="p-4 bg-white border-t border-stone-200 flex items-center gap-2"
      >
        <button
          type="button"
          onClick={startVoiceInput}
          title="Voice input (Web Speech API)"
          className={`px-3 py-2.5 rounded-xl border text-xs font-medium ${
            listening
              ? "border-red-500 bg-red-50 text-red-700"
              : "border-stone-300 text-stone-600 hover:bg-stone-50"
          }`}
        >
          {listening ? "Listening..." : "Mic"}
        </button>
        <button
          type="button"
          onClick={() => {
            setSpeakReplies((v) => !v);
            if (typeof window !== "undefined" && "speechSynthesis" in window) {
              window.speechSynthesis.cancel();
            }
          }}
          title="Toggle spoken replies (Speech Synthesis)"
          className={`px-3 py-2.5 rounded-xl border text-xs font-medium ${
            speakReplies
              ? "border-emerald-500 bg-emerald-50 text-emerald-700"
              : "border-stone-300 text-stone-600 hover:bg-stone-50"
          }`}
        >
          {speakReplies ? "Voice On" : "Mute"}
        </button>
        <input
          value={input}
          onChange={handleInputChange}
          placeholder="Ask Genie in English or Hinglish..."
          className="flex-1 border border-stone-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
        <button
          type="submit"
          disabled={isLoading || !input.trim()}
          className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-medium disabled:opacity-50"
        >
          Send
        </button>
      </form>

      {cartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30">
          <div className="w-full max-w-sm bg-white h-full shadow-xl flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-stone-200">
              <div>
                <h2 className="font-bold text-base text-stone-900">Your Cart</h2>
                {cart?.restaurant && (
                  <p className="text-xs text-stone-500">
                    {cart.restaurant.name} • ETA {cart.eta_minutes ?? "—"} min
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="text-sm text-stone-500 hover:text-stone-900 px-2 py-1"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {!cart || cart.items.length === 0 ? (
                <p className="text-sm text-stone-500 text-center py-12">
                  Your cart is empty. Add dishes from Genie chat!
                </p>
              ) : (
                cart.items.map((item) => (
                  <div
                    key={item.dish_id}
                    className="p-3 rounded-xl border border-stone-200 flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="text-xs font-semibold text-stone-900">{item.name}</p>
                      <p className="text-[11px] text-stone-500">
                        ₹{item.unit_price_inr} each • Line ₹{item.line_total_inr}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void updateCartQty(item.dish_id, item.quantity - 1)}
                        className="w-6 h-6 rounded border border-stone-300 text-xs font-bold hover:bg-stone-100"
                      >
                        −
                      </button>
                      <span className="text-xs font-semibold w-5 text-center">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => void updateCartQty(item.dish_id, item.quantity + 1)}
                        className="w-6 h-6 rounded border border-stone-300 text-xs font-bold hover:bg-stone-100"
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {cart && cart.items.length > 0 && (
              <div className="p-5 border-t border-stone-200 space-y-2 text-xs">
                <div className="flex justify-between text-stone-600">
                  <span>Subtotal</span>
                  <span>₹{cart.subtotal_inr}</span>
                </div>
                <div className="flex justify-between text-stone-600">
                  <span>Delivery Fee</span>
                  <span>₹{cart.delivery_fee_inr}</span>
                </div>
                <div className="flex justify-between text-stone-600">
                  <span>Tax (5%)</span>
                  <span>₹{cart.tax_inr}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-stone-900 pt-2 border-t border-stone-100">
                  <span>Total</span>
                  <span>₹{cart.total_inr}</span>
                </div>
                {cart.requires_high_value_confirmation && (
                  <p className="text-[11px] text-amber-700 font-medium">
                    Orders above ₹2,000 require explicit confirmation at checkout.
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCartOpen(false);
                    void append({ role: "user", content: "Preview my order for checkout" });
                  }}
                  className="w-full mt-2 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-semibold text-sm transition"
                >
                  Preview & Checkout
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
