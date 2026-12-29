export type Locale = 'zh-TW' | 'en';
export type SpaceType = 'OPEN_SPACE' | 'CURTAIN_PARTITION' | 'PRIVATE_ROOM';
export type Clock = () => Date;

export interface Space {
  id: string;
  title: string;
  description: string | null;
  city: string;
  district: string;
  spaceType: SpaceType;
  isFullyPrivate: boolean;
  hourlyRate: number | null;
  halfDayRate: number | null;
  fullDayRate: number | null;
  minimumHours: number | null;
  maxCapacity: number | null;
  equipment: string[];
  recommendedServices: string[];
  prohibitedServices: string[];
  cameraDisclosureStatus: 'NONE' | 'ENTRANCE_ONLY' | null;
  coverPhotoUrl: string | null;
  photos: { url: string }[];
  roomScanUrl: string | null;
  ratingAvg: number;
  ratingCount: number;
  updatedAt: string | null;
}

export interface BeauticianService {
  name: string;
  category: string;
  price: number;
  durationMin: number | null;
  description: string | null;
}

export interface Beautician {
  id: string;
  slug: string | null;
  displayName: string;
  bio: string | null;
  specialties: string[];
  licenses: string[];
  yearsExperience: number | null;
  serviceArea: { city: string; district: string } | null;
  ratingAvg: number;
  ratingCount: number;
  services: BeauticianService[];
  serviceCount: number;
  portfolioUrls: string[];
  portfolioPreviewUrl: string | null;
  socialLinks: { key: string; href: string }[];
  updatedAt: string | null;
}

export interface TimeSlot {
  startTime: string;
  endTime: string;
}

export interface AvailabilityDay {
  date: string;
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
  bookedSlots: TimeSlot[];
  blockedSlots: TimeSlot[];
}

export type AvailabilityResult =
  | { kind: 'ok'; minBookingHours: number | null; maxDate: string | null; days: AvailabilityDay[] }
  | { kind: 'not_open' }
  | { kind: 'not_found' }
  | { kind: 'invalid_range' }
  | { kind: 'unavailable' };

/**
 * Read-only data boundary. Implementations must return only public listings.
 * Output mappers in present.ts copy an explicit allowlist of fields, so extra
 * fields attached to provider records never reach the client.
 */
export interface MarketplaceProvider {
  listSpaces(): Promise<Space[]>;
  getSpace(id: string): Promise<Space | null>;
  listBeauticians(): Promise<Beautician[]>;
  getBeautician(ref: string): Promise<{ beautician: Beautician; complete: boolean } | null>;
  getAvailability(spaceId: string, from: string, to: string): Promise<AvailabilityResult>;
}

export interface Links {
  canonical: string;
  share: string;
}

export interface LinkProvider {
  page(path: string): Links;
  space(id: string): Links;
  beautician(ref: string): Links;
}
