/**
 * Parses open_hours strings like "10:00-23:00" or overnight spans like "18:00-02:00".
 * Note: In eval mode, restaurant.isOpen from DB is authoritative.
 */
export function isWithinOpenHours(openHours: string, atDate: Date): boolean {
  const match = openHours.trim().match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
  if (!match) return true;

  const startH = Number(match[1]);
  const startM = Number(match[2]);
  const endH = Number(match[3]);
  const endM = Number(match[4]);

  const startMin = startH * 60 + startM;
  const endMin = endH * 60 + endM;
  const nowMin = atDate.getHours() * 60 + atDate.getMinutes();

  if (startMin === endMin) return true; // 24 hours
  if (endMin > startMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight span (e.g. 18:00-02:00)
  return nowMin >= startMin || nowMin < endMin;
}

export function isRestaurantOpen(
  restaurant: { isOpen: boolean; openHours: string },
  options?: { clockOverride?: Date; enforceSchedule?: boolean }
): boolean {
  if (!restaurant.isOpen) return false;
  if (options?.enforceSchedule && options.clockOverride) {
    return isWithinOpenHours(restaurant.openHours, options.clockOverride);
  }
  return true;
}
