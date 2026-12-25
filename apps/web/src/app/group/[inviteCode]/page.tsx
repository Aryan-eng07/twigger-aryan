"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

interface GroupOrderView {
  invite_code: string;
  title: string;
  status: string;
  restaurant: { id: string; name: string; city: string };
  participants: Array<{ id: string; display_name: string }>;
  items: Array<{
    participant_name: string;
    dish_id: string;
    dish_name: string;
    quantity: number;
    line_total_inr: number;
  }>;
  total_inr: number;
}

export default function GroupOrderPage() {
  const params = useParams<{ inviteCode: string }>();
  const [group, setGroup] = useState<GroupOrderView | null>(null);
  const [participantName, setParticipantName] = useState("");
  const [dishId, setDishId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    const res = await fetch(`${API_BASE}/api/group-orders/${params.inviteCode}`);
    const data = await res.json();
    if (res.ok) setGroup(data);
    else setError(data?.error?.message ?? "Group order not found");
  }

  useEffect(() => {
    void refresh();
  }, [params.inviteCode]);

  async function addItem(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch(`${API_BASE}/api/group-orders/${params.inviteCode}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        participant_name: participantName,
        dish_id: dishId,
        quantity,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setGroup(data);
      setDishId("");
    } else {
      setError(data?.error?.message ?? "Could not add item.");
    }
  }

  return (
    <main className="max-w-2xl mx-auto p-6">
      <Link href="/" className="text-sm text-brand-600 hover:underline">
        ← Back to Genie
      </Link>
      {error && (
        <div className="mt-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200">
          {error}
        </div>
      )}
      {group && (
        <div className="mt-4 space-y-6">
          <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm">
            <div className="flex justify-between">
              <div>
                <h1 className="text-xl font-bold">{group.title}</h1>
                <p className="text-sm text-stone-500">
                  {group.restaurant.name} ({group.restaurant.id}) • Code:{" "}
                  <span className="font-mono font-semibold">{group.invite_code}</span>
                </p>
              </div>
              <span className="h-fit px-3 py-1 rounded-full text-xs font-semibold bg-stone-100">
                {group.status}
              </span>
            </div>

            <ul className="mt-4 space-y-2 text-sm">
              {group.items.map((item, idx) => (
                <li key={idx} className="flex justify-between border-b border-stone-100 pb-2">
                  <span>
                    <strong className="text-brand-600">{item.participant_name}</strong>:{" "}
                    {item.quantity} × {item.dish_name}
                  </span>
                  <span>₹{item.line_total_inr}</span>
                </li>
              ))}
              {group.items.length === 0 && (
                <li className="text-stone-400 text-xs">No items added yet.</li>
              )}
            </ul>
            <div className="mt-4 text-right font-semibold">Total: ₹{group.total_inr}</div>
          </div>

          {group.status === "OPEN" && (
            <form
              onSubmit={addItem}
              className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm space-y-3"
            >
              <h2 className="font-semibold text-sm">Join & Add Your Dish</h2>
              <input
                required
                placeholder="Your name"
                value={participantName}
                onChange={(e) => setParticipantName(e.target.value)}
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-3 gap-3">
                <input
                  required
                  placeholder="Dish ID (e.g. D0001)"
                  value={dishId}
                  onChange={(e) => setDishId(e.target.value)}
                  className="col-span-2 border border-stone-300 rounded-lg px-3 py-2 text-sm"
                />
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={quantity}
                  onChange={(e) => setQuantity(Number(e.target.value))}
                  className="border border-stone-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <button className="w-full bg-brand-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-brand-700">
                Add to Group Order
              </button>
            </form>
          )}
        </div>
      )}
    </main>
  );
}
