import type { Locale, SpaceType } from './types.js';

export const CITIES = [
  { zh: '台北市', en: 'Taipei' },
  { zh: '新北市', en: 'New Taipei' },
  { zh: '台中市', en: 'Taichung' },
] as const;

export const DISTRICTS: Record<string, string> = {
  大安區: "Da'an",
  信義區: 'Xinyi',
  中山區: 'Zhongshan',
  松山區: 'Songshan',
  板橋區: 'Banqiao',
  西屯區: 'Xitun',
};

// [stored Chinese label, English label, additional matching aliases]
const TAGS: [string, string, string[]][] = [
  ['臉部護膚', 'Facial care', ['facial', 'facials', 'skincare', '美容', '護膚']],
  ['美睫', 'Lash extensions', ['lash', 'lashes', '嫁接睫毛']],
  ['美甲', 'Nails', ['nail', 'manicure']],
  ['霧眉', 'Brows', ['brow', 'eyebrows']],
  ['按摩', 'Massage', []],
  ['美髮', 'Hair', ['haircut']],
  ['彩妝', 'Makeup', []],
  ['紋繡', 'Permanent makeup', []],
  ['美容床', 'Beauty bed', ['treatment bed']],
  ['洗手台', 'Sink', ['wash basin']],
  ['蒸臉機', 'Facial steamer', ['steamer']],
  ['美甲桌', 'Nail table', []],
  ['洗髮台', 'Shampoo station', []],
  ['個人置物櫃', 'Locker', []],
  ['Wi-Fi', 'Wi-Fi', ['wifi']],
];

export function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/[’‘`]/g, "'").replace(/^臺/, '台');
}

export function label(value: string, locale: Locale): string {
  if (locale === 'zh-TW') return value;
  return TAGS.find(([zh]) => zh === value)?.[1] ?? value;
}

export function matchesTag(values: string[], query: string): boolean {
  const q = normalize(query);
  if (!q) return true;
  return values.some((value) => {
    const entry = TAGS.find(([zh]) => zh === value);
    const candidates = entry ? [entry[0], entry[1], ...entry[2]] : [value];
    return candidates.some((candidate) => normalize(candidate).includes(q));
  });
}

export function cityLabel(city: string, locale: Locale): string {
  return locale === 'en' ? (CITIES.find((c) => c.zh === city)?.en ?? city) : city;
}

export function districtLabel(district: string, locale: Locale): string {
  return locale === 'en' ? (DISTRICTS[district] ?? district) : district;
}

const stripApostrophe = (s: string) => normalize(s).replaceAll("'", '');

export function cityMatches(city: string | null | undefined, query: string): boolean {
  if (!city) return false;
  const en = cityLabel(city, 'en').toLowerCase();
  return [city.toLowerCase(), city.replace(/[市縣]$/, '').toLowerCase(), en, en + ' city'].includes(normalize(query));
}

export function districtMatches(district: string | null | undefined, query: string): boolean {
  if (!district) return false;
  const en = districtLabel(district, 'en');
  return [district, district.replace(/[區鄉鎮市]$/, ''), en, en + ' district']
    .map(stripApostrophe)
    .includes(stripApostrophe(query));
}

export const SPACE_TYPES: Record<SpaceType, Record<Locale, string>> = {
  OPEN_SPACE: { 'zh-TW': '開放空間', en: 'Open space' },
  CURTAIN_PARTITION: { 'zh-TW': '布簾隔間', en: 'Curtain partition' },
  PRIVATE_ROOM: { 'zh-TW': '獨立房間', en: 'Private room' },
};
