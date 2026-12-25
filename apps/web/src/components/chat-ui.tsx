"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

function LiveOrderCard({ initialOrder }: { initialOrder: any }) {
  const [order, setOrder] = useState<any>(initialOrder);
  const stages = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

  useEffect(() => {
    const token = localStorage.getItem("twiggy_token");
    if (!token || !initialOrder?.order_id) return;
    if (order.status === "DELIVERED" || order.status === "CANCELLED") return;

    const es = new EventSource(
      `${API_BASE}/api/orders/${initialOrder.order_id}/stream?token=${encodeURIComponent(token)}`
    );
    es.addEventListener("order", (ev) => {
      setOrder(JSON.parse((ev as MessageEvent).data));
    });
    es.addEventListener("done", () => es.close());
    es.onerror = () => es.close();
    return () => es.close();
  }, [initialOrder?.order_id]);

  const activeIdx = stages.indexOf(order.status);
  const latestMsg =
    Array.isArray(order.events) && order.events.length > 0
      ? order.events[order.events.length - 1].message
      : "";

  return (
    <div className="p-3.5 rounded-xl bg-white border border-emerald-200 text-xs space-y-2.5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-stone-900">
            {order.restaurant?.name ?? "Order"} •{" "}
            <span className="font-mono text-[11px] text-stone-500">{order.order_id}</span>
          </p>
          <p className="text-[11px] text-stone-500">
            {order.delivery_address} • ETA {order.eta_minutes} min • ₹{order.total_inr}
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 whitespace-nowrap">
          {order.status}
        </span>
      </div>

      {order.status !== "CANCELLED" && (
        <div className="grid grid-cols-5 gap-1.5">
          {stages.map((s, idx) => (
            <div key={s} className="text-center">
              <div
                className={`h-1.5 rounded-full transition-colors ${
                  idx <= activeIdx ? "bg-emerald-500" : "bg-stone-200"
                }`}
              />
              <p className="text-[9px] text-stone-500 mt-1 truncate">
                {s.replace(/_/g, " ")}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="text-[11px] text-stone-500 flex items-center gap-1.5">
          {order.status !== "DELIVERED" && order.status !== "CANCELLED" && (
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          )}
          {latestMsg || "Live updates active"}
        </span>
        <Link
          href={`/orders/${order.order_id}`}
          className="text-[11px] font-semibold text-brand-600 hover:underline whitespace-nowrap"
        >
          Full Tracker →
        </Link>
      </div>
    </div>
  );
}

function renderInline(text: string): React.ReactNode[] {
  const cleaned = text.replace(/\\([*_`])/g, "$1");
  const parts = cleaned.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-stone-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-stone-100 text-[12px] font-mono">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function ChatMarkdown({ content }: { content: string }) {
  const lines = content.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Markdown table
    if (
      line.trim().startsWith("|") &&
      lines[i + 1]?.trim().match(/^\|[\s:-]+\|/)
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());

      const headers = parseRow(line);
      i += 2; // skip header & separator
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        rows.push(parseRow(lines[i]!));
        i++;
      }

      blocks.push(
        <div key={`tbl-${i}`} className="overflow-x-auto my-2 rounded-xl border border-stone-200">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-stone-50 text-stone-600">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2 font-semibold border-b border-stone-200 whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className="border-b border-stone-100 last:border-0 hover:bg-stone-50/60">
                  {r.map((cell, ci) => (
                    <td key={ci} className="px-3 py-2 text-stone-700">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Bullet list
    if (line.trim().startsWith("- ") || line.trim().startsWith("* ")) {
      const items: string[] = [];
      while (
        i < lines.length &&
        ((lines[i] ?? "").trim().startsWith("- ") || (lines[i] ?? "").trim().startsWith("* "))
      ) {
        items.push((lines[i] ?? "").trim().slice(2));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-5 space-y-1 my-1.5 text-sm text-stone-700">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      blocks.push(<div key={`br-${i}`} className="h-1.5" />);
      i++;
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="leading-relaxed">
        {renderInline(line)}
      </p>
    );
    i++;
  }

  return <div className="space-y-1">{blocks}</div>;
}

interface ToolInvocationLike {
  toolCallId: string;
  toolName: string;
  state: string;
  result?: any;
}

export function ToolCards({
  invocations,
  onQuickPrompt,
}: {
  invocations: ToolInvocationLike[];
  onQuickPrompt: (prompt: string) => void;
}) {
  return (
    <div className="mt-3 space-y-2.5">
      {invocations.map((ti) => {
        if (ti.state !== "result" || !ti.result) {
          return (
            <div
              key={ti.toolCallId}
              className="text-[11px] text-stone-400 flex items-center gap-1.5"
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-brand-500 animate-pulse" />
              Calling <span className="font-mono">{ti.toolName}</span>...
            </div>
          );
        }

        const res = ti.result;

        // rag_search dish cards
        if (ti.toolName === "rag_search" && Array.isArray(res.results) && res.results.length > 0) {
          return (
            <div key={ti.toolCallId} className="grid sm:grid-cols-2 gap-2">
              {res.results.slice(0, 4).map((d: any) => (
                <div
                  key={d.dish_id}
                  className="p-3 rounded-xl bg-stone-50 border border-stone-200 flex flex-col justify-between gap-2"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-xs text-stone-900">{d.dish_name}</p>
                      <span className="text-xs font-bold text-brand-600 whitespace-nowrap">
                        ₹{d.price_inr}
                      </span>
                    </div>
                    <p className="text-[11px] text-stone-500 mt-0.5">
                      {d.restaurant_name} • {d.cuisine}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-1.5 text-[10px]">
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">
                        {d.rating}★
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-stone-200/70 text-stone-700">
                        {d.eta_minutes} min
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-700">
                        Spice {d.spice_level}/5
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onQuickPrompt(`Add 1 x ${d.dish_name} (${d.dish_id}) to my cart`)
                    }
                    className="w-full py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-medium transition"
                  >
                    + Add to Cart
                  </button>
                </div>
              ))}
            </div>
          );
        }

        // search_restaurants cards
        if (
          ti.toolName === "search_restaurants" &&
          Array.isArray(res.restaurants) &&
          res.restaurants.length > 0
        ) {
          return (
            <div key={ti.toolCallId} className="grid sm:grid-cols-2 gap-2">
              {res.restaurants.slice(0, 4).map((r: any) => (
                <div
                  key={r.id}
                  className="p-3 rounded-xl bg-stone-50 border border-stone-200 flex flex-col justify-between gap-2"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-xs text-stone-900">{r.name}</p>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                        {r.rating}★
                      </span>
                    </div>
                    <p className="text-[11px] text-stone-500 mt-0.5">
                      {r.cuisine} • {r.eta_minutes} min • From ₹{r.starting_price_inr ?? "—"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onQuickPrompt(`Show menu for ${r.name} (${r.id})`)}
                    className="w-full py-1.5 rounded-lg border border-brand-600 text-brand-600 hover:bg-brand-50 text-[11px] font-medium transition"
                  >
                    View Menu
                  </button>
                </div>
              ))}
            </div>
          );
        }

        // preview_order confirmation card
        if (ti.toolName === "preview_order" && res.confirmation_id) {
          return (
            <div
              key={ti.toolCallId}
              className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs space-y-2"
            >
              <div className="flex justify-between font-semibold text-stone-900">
                <span>Order Preview Ready</span>
                <span>₹{res.total_inr}</span>
              </div>
              <p className="text-[11px] text-stone-600">
                Deliver to: <strong>{res.delivery_address}</strong> • ETA {res.eta_minutes} min
              </p>
              {res.requires_high_value_confirmation && (
                <p className="text-[11px] text-red-700 font-medium">
                  High-value order (&gt; ₹2,000): requires explicit confirmation.
                </p>
              )}
              <button
                type="button"
                onClick={() =>
                  onQuickPrompt(
                    res.requires_high_value_confirmation
                      ? `Yes, I confirm the high-value order of ₹${res.total_inr}. Place the order now with confirmation_id ${res.confirmation_id} and high_value_confirmed=true.`
                      : `Confirm and place my order with confirmation_id ${res.confirmation_id}.`
                  )
                }
                className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
              >
                Confirm & Place Order (₹{res.total_inr})
              </button>
            </div>
          );
        }

        // add_to_cart / view_cart interactive summary card
        if (
          (ti.toolName === "view_cart" || ti.toolName === "add_to_cart") &&
          Array.isArray(res.items)
        ) {
          if (res.items.length === 0) {
            return (
              <div
                key={ti.toolCallId}
                className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-xs text-stone-500"
              >
                Your cart is currently empty.
              </div>
            );
          }
          return (
            <div
              key={ti.toolCallId}
              className="p-3.5 rounded-xl bg-white border border-stone-200 text-xs space-y-2 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <p className="font-semibold text-stone-900">
                  Cart • {res.restaurant?.name ?? "Order"}
                </p>
                <span className="text-[11px] text-stone-500">
                  ETA {res.eta_minutes ?? "—"} min
                </span>
              </div>
              <ul className="space-y-1 border-y border-stone-100 py-2">
                {res.items.map((item: any) => (
                  <li key={item.dish_id} className="flex justify-between text-stone-700">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span className="font-medium">₹{item.line_total_inr}</span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-between text-[11px] text-stone-500">
                <span>Subtotal ₹{res.subtotal_inr} • Delivery ₹{res.delivery_fee_inr} • Tax ₹{res.tax_inr}</span>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span className="font-bold text-stone-900 text-sm">Total ₹{res.total_inr}</span>
                <button
                  type="button"
                  onClick={() => onQuickPrompt("Preview my order for checkout")}
                  className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-semibold transition"
                >
                  Preview Order →
                </button>
              </div>
            </div>
          );
        }

        // track_order / cancel_order / place_order live SSE tracking card (G3)
        if (
          (ti.toolName === "track_order" ||
            ti.toolName === "cancel_order" ||
            ti.toolName === "place_order") &&
          res.order_id
        ) {
          return <LiveOrderCard key={ti.toolCallId} initialOrder={res} />;
        }

        return (
          <div key={ti.toolCallId} className="text-[11px] text-stone-400">
            MCP: <span className="font-mono">{ti.toolName}</span> (done)
          </div>
        );
      })}
    </div>
  );
}
