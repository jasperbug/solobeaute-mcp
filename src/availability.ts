import type { AvailabilityDay, TimeSlot } from './types.js';

export const MAX_ADVANCE_DAYS = 30;
export const MAX_AVAILABILITY_DAYS = 14;
export const DEFAULT_AVAILABILITY_DAYS = 7;
export const DEFAULT_MIN_BOOKING_HOURS = 2;

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function taipeiNow(now: Date = new Date()): { date: string; minutes: number } {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  return { date: shifted.toISOString().slice(0, 10), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

export function dateList(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function nextSaturday(now: Date = new Date()): string {
  const today = taipeiNow(now).date;
  const delta = (6 - weekday(today) + 7) % 7;
  return addDays(today, delta || 7);
}

export function resolveAvailabilityRange(
  input: { from?: string | undefined; to?: string | undefined },
  now: Date = new Date(),
): { from: string; to: string } | null {
  const today = taipeiNow(now).date;
  const from = input.from?.trim() || today;
  if (!isValidDate(from)) return null;
  const maxDate = addDays(today, MAX_ADVANCE_DAYS);
  const defaultTo = addDays(from, DEFAULT_AVAILABILITY_DAYS - 1);
  const to = input.to?.trim() || (defaultTo > maxDate ? maxDate : defaultTo);
  if (!isValidDate(to)) return null;
  if (from < addDays(today, -1) || to < from || to > maxDate) return null;
  if (dateList(from, to).length > MAX_AVAILABILITY_DAYS) return null;
  return { from, to };
}

function toMinutes(value: string): number {
  if (!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value)) {
    throw new Error('Provider returned an invalid time');
  }
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Opening hours minus occupied time. Only gaps long enough for the minimum rental remain. */
export function freeSlotsForDay(
  day: AvailabilityDay,
  minBookingHours: number | null,
  now: { date: string; minutes: number },
): TimeSlot[] {
  if (!day.isOpen || !day.openTime || !day.closeTime || day.date < now.date) return [];
  let open = toMinutes(day.openTime);
  const close = toMinutes(day.closeTime);
  if (day.date === now.date) {
    open = Math.max(open, Math.ceil(now.minutes / 30) * 30);
  }
  if (close <= open) return [];

  let pieces: [number, number][] = [[open, close]];
  for (const slot of [...day.bookedSlots, ...day.blockedSlots]) {
    const start = toMinutes(slot.startTime);
    const end = toMinutes(slot.endTime);
    if (end <= start) throw new Error('Provider returned an invalid occupied interval');
    pieces = pieces.flatMap(([s, e]): [number, number][] => {
      if (end <= s || start >= e) return [[s, e]];
      const remaining: [number, number][] = [];
      if (start > s) remaining.push([s, start]);
      if (end < e) remaining.push([end, e]);
      return remaining;
    });
  }
  const minimum = (minBookingHours ?? DEFAULT_MIN_BOOKING_HOURS) * 60;
  return pieces
    .filter(([s, e]) => e - s >= minimum)
    .map(([s, e]) => ({ startTime: toTime(s), endTime: toTime(e) }));
}
