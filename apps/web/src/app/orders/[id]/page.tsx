"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

interface OrderSnapshot {
  order_id: string;
  status: string;
  restaurant: { name: string; city: string };
  delivery_address: string;
  eta_minutes: number;
  total_inr: number;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price_inr: number }>;
  events: Array<{ id: string; status: string; message: string; created_at: string }>;
}

export default function OrderTrackingPage() {
  const params = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem("twiggy_token");
    if (!token || !params.id) {
      setError("Please sign in to track this order.");
      return;
    }

    const es = new EventSource(
      `${API_BASE}/api/orders/${params.id}/stream?token=${encodeURIComponent(token)}`
    );
    es.addEventListener("order", (ev) => {
      setOrder(JSON.parse((ev as MessageEvent).data));
    });
    es.addEventListener("done", () => es.close());
    es.onerror = () => {
      es.close();
      // Fallback single fetch
      fetch(`${API_BASE}/api/orders/${params.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.order_id) setOrder(d);
          else setError(d?.error?.message ?? "Order unavailable");
        })
        .catch(() => setError("Failed to load order."));
    };

    return () => es.close();
  }, [params.id]);

  async function handleCancel() {
    const token = localStorage.getItem("twiggy_token");
    if (!token || !order) return;
    setCancelling(true);
    try {
      const res = await fetch(`${API_BASE}/api/orders/${order.order_id}/cancel`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Cancelled by user from tracker" }),
      });
      const data = await res.json();
      if (res.ok) setOrder(data);
      else setError(data?.error?.message ?? "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  }

  const activeIndex = order ? STAGES.indexOf(order.status) : -1;

  return (
    <main className="max-w-2xl mx-auto p-6">
      <Link href="/" className="text-sm text-brand-600 hover:underline">
        ← Back to Genie
      </Link>

      <h1 className="text-2xl font-bold mt-4">Live Order Tracking</h1>
      {error && (
        <div className="mt-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200">
          {error}
        </div>
      )}

      {order && (
        <div className="mt-6 space-y-6">
          <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-xs text-stone-500 uppercase tracking-wide">{order.order_id}</p>
                <h2 className="text-lg font-semibold mt-1">{order.restaurant.name}</h2>
                <p className="text-sm text-stone-500">{order.delivery_address}</p>
              </div>
              <div className="text-right">
                <span className="inline-block px-3 py-1 rounded-full text-xs font-semibold bg-brand-100 text-brand-700">
                  {order.status}
                </span>
                <p className="text-xs text-stone-500 mt-2">ETA: {order.eta_minutes} min</p>
                <p className="font-semibold text-sm mt-1">₹{order.total_inr}</p>
              </div>
            </div>

            {order.status !== "CANCELLED" && (
              <div className="grid grid-cols-5 gap-2 mt-6">
                {STAGES.map((stage, idx) => (
                  <div key={stage} className="text-center">
                    <div
                      className={`h-2 rounded-full ${
                        idx <= activeIndex ? "bg-brand-500" : "bg-stone-200"
                      }`}
                    />
                    <p className="text-[10px] mt-1.5 text-stone-600 font-medium">
                      {stage.replace(/_/g, " ")}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {(order.status === "PLACED" || order.status === "ACCEPTED") && (
              <button
                onClick={handleCancel}
                disabled={cancelling}
                className="mt-6 text-xs px-3 py-1.5 rounded-lg border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                {cancelling ? "Cancelling..." : "Cancel Order"}
              </button>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm">
            <h3 className="font-semibold text-sm mb-3">Items</h3>
            <ul className="space-y-2 text-sm">
              {order.items.map((item) => (
                <li key={item.dish_id} className="flex justify-between">
                  <span>
                    {item.quantity} × {item.name}
                  </span>
                  <span className="text-stone-600">
                    ₹{(item.unit_price_inr * item.quantity).toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm">
            <h3 className="font-semibold text-sm mb-3">Timeline</h3>
            <ul className="space-y-3">
              {order.events.map((ev) => (
                <li key={ev.id} className="flex justify-between text-sm border-l-2 border-brand-500 pl-3">
                  <div>
                    <p className="font-medium">{ev.status}</p>
                    <p className="text-stone-500 text-xs">{ev.message}</p>
                  </div>
                  <span className="text-xs text-stone-400">
                    {new Date(ev.created_at).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </main>
  );
}
