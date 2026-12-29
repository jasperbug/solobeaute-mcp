import { CITIES, cityLabel, label, SPACE_TYPES } from './labels.js';
import type { LinkProvider, Locale, Space, SpaceType } from './types.js';

export function summarize(values: (number | null)[]) {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { count: 0, min: null, max: null, median: null };
  const mid = Math.floor(n / 2);
  const median = n % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { count: n, min: sorted[0]!, max: sorted[n - 1]!, median };
}

const share = (count: number, total: number) => (total ? Math.round((count / total) * 1000) / 1000 : 0);

function frequencies(values: string[], total: number) {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([label, count]) => ({ label, count, share: share(count, total) }));
}

export function priceOverview(spaces: Space[], locale: Locale, links: LinkProvider) {
  const hourly = spaces
    .map((s) => s.hourlyRate)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const percentile = (p: number) => hourly[Math.max(1, Math.ceil(p * hourly.length)) - 1]!;

  const bands = [
    { en: 'Under NT$250', zh: '未滿 NT$250', min: 0, max: 250 },
    { en: 'NT$250–349', zh: 'NT$250–349', min: 250, max: 350 },
    { en: 'NT$350–449', zh: 'NT$350–449', min: 350, max: 450 },
    { en: 'NT$450 and above', zh: 'NT$450 以上', min: 450, max: Infinity },
  ];
  const cities = [...new Set([...CITIES.map((c) => c.zh as string), ...spaces.map((s) => s.city)])];
  const ratios = spaces.flatMap((s) => (s.fullDayRate && s.hourlyRate ? [s.fullDayRate / s.hourlyRate] : []));
  const services = [...new Set(spaces.flatMap((s) => s.recommendedServices))];
  const updated = spaces.flatMap((s) => (s.updatedAt ? [s.updatedAt] : [])).sort();
  const hourlySummary = summarize(hourly);

  return {
    currency: 'TWD',
    publicSpaces: spaces.length,
    cities: new Set(spaces.map((s) => s.city)).size,
    hourly: hourlySummary,
    hourlyMiddleHalf: hourly.length >= 4 ? { q1: percentile(0.25), q3: percentile(0.75) } : null,
    hourlyBands: bands
      .map((b) => {
        const count = hourly.filter((r) => r >= b.min && r < b.max).length;
        return { label: locale === 'en' ? b.en : b.zh, count, share: share(count, hourly.length) };
      })
      .filter((r) => r.count > 0),
    byCity: cities
      .filter((city) => spaces.some((s) => s.city === city))
      .map((city) => ({
        city: cityLabel(city, locale),
        ...summarize(spaces.filter((s) => s.city === city).map((s) => s.hourlyRate)),
        url: links.page('/spaces').canonical,
      }))
      .filter((r) => r.count > 0),
    bySpaceType: (Object.keys(SPACE_TYPES) as SpaceType[])
      .map((type) => ({
        spaceType: SPACE_TYPES[type][locale],
        ...summarize(spaces.filter((s) => s.spaceType === type).map((s) => s.hourlyRate)),
      }))
      .filter((r) => r.count > 0),
    halfDay: summarize(spaces.map((s) => s.halfDayRate)),
    fullDay: summarize(spaces.map((s) => s.fullDayRate)),
    fullDayHoursEquivalent: (() => {
      const m = summarize(ratios).median;
      return m === null ? null : Math.round(m * 10) / 10;
    })(),
    minimumHours: frequencies(
      spaces.flatMap((s) =>
        s.minimumHours === null ? [] : [locale === 'en' ? `${s.minimumHours} hours` : `${s.minimumHours} 小時`],
      ),
      spaces.length,
    ),
    services: frequencies(spaces.flatMap((s) => [...new Set(s.recommendedServices)].map((v) => label(v, locale))), spaces.length),
    equipment: frequencies(spaces.flatMap((s) => [...new Set(s.equipment)].map((v) => label(v, locale))), spaces.length)
      .filter((r) => r.count >= 2)
      .slice(0, 12),
    professions: services.map((service) => {
      const matching = spaces.filter((s) => s.recommendedServices.includes(service));
      return {
        profession: label(service, locale),
        spaces: matching.length,
        hourly: summarize(matching.map((s) => s.hourlyRate)),
      };
    }),
    lastSpaceUpdate: updated.at(-1) ?? null,
  };
}
