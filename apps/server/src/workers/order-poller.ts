import { orderEvents, orders, eq, sql, type TwiggyDb } from "@twiggy/db";
import type { OrderStatus } from "@twiggy/contracts";
import { getNextOrderStatus, getOrderStatusMessage } from "@twiggy/domain";
import { generateId } from "../auth.js";

const STAGE_SECONDS = Number(process.env.ORDER_STAGE_SECONDS ?? "15");
const POLL_INTERVAL_MS = Number(process.env.ORDER_POLLER_INTERVAL_MS ?? "3000");

export class OrderStatusPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  public lastHeartbeatAt: Date | null = null;

  constructor(private readonly db: TwiggyDb) {}

  start() {
    if (this.timer) return;
    this.lastHeartbeatAt = new Date();
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_INTERVAL_MS);
    this.timer.unref?.();
    console.log(`[poller] Started (interval=${POLL_INTERVAL_MS}ms, stage=${STAGE_SECONDS}s)`);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    this.lastHeartbeatAt = new Date();

    try {
      await this.db.transaction(async (tx) => {
        const result = await tx.execute(sql`
          SELECT id, status
          FROM orders
          WHERE next_transition_at IS NOT NULL
            AND next_transition_at <= NOW()
            AND status NOT IN ('DELIVERED', 'CANCELLED')
          ORDER BY next_transition_at ASC
          LIMIT 25
          FOR UPDATE SKIP LOCKED
        `);

        const dueRows = result.rows as Array<{ id: string; status: OrderStatus }>;
        for (const row of dueRows) {
          const next = getNextOrderStatus(row.status);
          if (!next) continue;

          const nextTransitionAt =
            next === "DELIVERED"
              ? null
              : new Date(Date.now() + STAGE_SECONDS * 1000);

          await tx
            .update(orders)
            .set({
              status: next,
              nextTransitionAt,
              updatedAt: new Date(),
            })
            .where(eq(orders.id, row.id));

          await tx.insert(orderEvents).values({
            id: generateId("ev"),
            orderId: row.id,
            status: next,
            message: getOrderStatusMessage(next),
            metadataJson: { automated: true },
          });
        }
      });
    } catch (err) {
      console.error("[poller] tick error:", err);
    } finally {
      this.running = false;
    }
  }
}
