import { cityLabel, districtLabel, label, SPACE_TYPES } from './labels.js';
import type { Beautician, LinkProvider, Locale, Space } from './types.js';

export const SITE_URL = 'https://www.solobeaute.com';

/** Fictional listings point to reserved example domains, never to real listing pages. */
export const demoLinks: LinkProvider = {
  page: (path) => {
    const url = SITE_URL + path;
    return { canonical: url, share: url };
  },
  space: (id) => {
    const url = `https://example.com/demo/spaces/${encodeURIComponent(id)}`;
    return { canonical: url, share: url };
  },
  beautician: (ref) => {
    const url = `https://example.com/demo/beauticians/${encodeURIComponent(ref)}`;
    return { canonical: url, share: url };
  },
};

export function truncate(text: string | null, max: number): string | null {
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

const rating = (avg: number, count: number) => (count > 0 ? Math.round(avg * 10) / 10 : null);
const beauticianRef = (b: Beautician) => b.slug ?? b.id;

export function spaceSummary(s: Space, locale: Locale, links: LinkProvider) {
  return {
    id: s.id,
    title: s.title,
    city: cityLabel(s.city, locale),
    district: districtLabel(s.district, locale),
    spaceType: s.spaceType,
    spaceTypeLabel: SPACE_TYPES[s.spaceType][locale],
    currency: 'TWD',
    hourlyRate: s.hourlyRate,
    halfDayRate: s.halfDayRate,
    fullDayRate: s.fullDayRate,
    minimumHours: s.minimumHours,
    equipment: s.equipment.map((v) => label(v, locale)),
    recommendedServices: s.recommendedServices.map((v) => label(v, locale)),
    ratingAvg: rating(s.ratingAvg, s.ratingCount),
    ratingCount: s.ratingCount,
    coverPhotoUrl: s.coverPhotoUrl,
    links: links.space(s.id),
  };
}

export function spaceDetail(s: Space, locale: Locale, links: LinkProvider) {
  const cameraNotes = {
    NONE: { en: 'No cameras.', 'zh-TW': '沒有監視器。' },
    ENTRANCE_ONLY: { en: 'Camera at the entrance only.', 'zh-TW': '僅入口設有監視器。' },
  };
  return {
    ...spaceSummary(s, locale, links),
    description: truncate(s.description, 1500),
    isFullyPrivate: s.isFullyPrivate,
    maxCapacity: s.maxCapacity,
    prohibitedServices: s.prohibitedServices.map((v) => label(v, locale)),
    camera: s.cameraDisclosureStatus
      ? { status: s.cameraDisclosureStatus, note: cameraNotes[s.cameraDisclosureStatus][locale] }
      : null,
    photoUrls: s.photos.slice(0, 6).map((p) => p.url),
    has3dTour: Boolean(s.roomScanUrl),
    updatedAt: s.updatedAt,
    location:
      locale === 'en'
        ? 'City and district only; the street address is not provided here.'
        : '只提供縣市和行政區，這裡不提供詳細地址。',
  };
}

export function sortedServices(b: Beautician) {
  return [...b.services].sort((a, c) => a.price - c.price);
}

export function beauticianSummary(b: Beautician, locale: Locale, links: LinkProvider) {
  const ref = beauticianRef(b);
  return {
    ref,
    displayName: b.displayName,
    specialties: b.specialties.map((v) => label(v, locale)),
    serviceArea: b.serviceArea
      ? { city: cityLabel(b.serviceArea.city, locale), district: districtLabel(b.serviceArea.district, locale) }
      : null,
    ratingAvg: rating(b.ratingAvg, b.ratingCount),
    ratingCount: b.ratingCount,
    serviceCount: b.serviceCount,
    currency: 'TWD',
    lowestServicePrice: sortedServices(b)[0]?.price ?? null,
    portfolioPreviewUrl: b.portfolioPreviewUrl,
    links: links.beautician(ref),
  };
}

export function beauticianDetail(b: Beautician, complete: boolean, locale: Locale, links: LinkProvider) {
  return {
    ...beauticianSummary(b, locale, links),
    bio: truncate(b.bio, 800),
    licenses: [...b.licenses],
    yearsExperience: b.yearsExperience,
    services: sortedServices(b).map((s) => ({
      name: s.name,
      category: label(s.category, locale),
      price: s.price,
      currency: 'TWD',
      durationMin: s.durationMin,
      description: truncate(s.description, 300),
    })),
    servicesComplete: complete,
    portfolioImageUrls: b.portfolioUrls.slice(0, 6),
    socialLinks: b.socialLinks.map(({ key, href }) => ({ key, href })),
    updatedAt: b.updatedAt,
    booking:
      locale === 'en'
        ? 'SoloBeauté does not take client orders for beauty professionals; clients contact professionals through their own channels.'
        : 'SoloBeauté 不提供客人向職人下單；客人請透過職人自己的管道聯繫。',
  };
}
