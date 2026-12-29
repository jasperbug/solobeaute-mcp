import { addDays, dateList, isValidDate, MAX_ADVANCE_DAYS, taipeiNow, weekday } from '../availability.js';
import type {
  AvailabilityDay,
  Beautician,
  Clock,
  MarketplaceProvider,
  Space,
  SpaceType,
} from '../types.js';

interface SpaceFixture {
  title: string;
  city: string;
  district: string;
  type: SpaceType;
  hourly: number;
  services: string[];
  equipment: string[];
  closedOn?: number;
  availability?: 'ok' | 'not_open';
}

const FIXTURES: SpaceFixture[] = [
  {
    title: 'Demo Studio A — North Light Facial Room',
    city: '台北市', district: '大安區', type: 'PRIVATE_ROOM', hourly: 420,
    services: ['臉部護膚', '霧眉'], equipment: ['美容床', '蒸臉機', '洗手台', 'Wi-Fi'],
  },
  {
    title: 'Demo Studio B — Shared Lash Lounge',
    city: '台北市', district: '大安區', type: 'CURTAIN_PARTITION', hourly: 260,
    services: ['美睫', '臉部護膚'], equipment: ['美容床', '個人置物櫃', 'Wi-Fi'],
  },
  {
    title: 'Demo Studio C — Quiet Treatment Room',
    city: '台北市', district: '信義區', type: 'PRIVATE_ROOM', hourly: 480,
    services: ['臉部護膚', '按摩'], equipment: ['美容床', '洗手台', '蒸臉機'], closedOn: 0,
  },
  {
    title: 'Demo Studio D — Nail Workbench',
    city: '台北市', district: '中山區', type: 'OPEN_SPACE', hourly: 220,
    services: ['美甲', '彩妝'], equipment: ['美甲桌', '個人置物櫃', 'Wi-Fi'],
  },
  {
    title: 'Demo Studio E — Hair Station',
    city: '台北市', district: '松山區', type: 'OPEN_SPACE', hourly: 340,
    services: ['美髮', '彩妝'], equipment: ['洗髮台', '洗手台', 'Wi-Fi'],
  },
  {
    title: 'Demo Studio F — Private Suite',
    city: '新北市', district: '板橋區', type: 'PRIVATE_ROOM', hourly: 320,
    services: ['美睫', '美甲', '臉部護膚'], equipment: ['美容床', '美甲桌', '個人置物櫃'],
  },
  {
    title: 'Demo Studio G — Massage Room',
    city: '台中市', district: '西屯區', type: 'CURTAIN_PARTITION', hourly: 280,
    services: ['按摩'], equipment: ['美容床', '洗手台'], availability: 'not_open',
  },
  {
    title: 'Demo Studio H — Daylight Facial Room',
    city: '台北市', district: '大安區', type: 'PRIVATE_ROOM', hourly: 540,
    services: ['臉部護膚', '按摩'], equipment: ['美容床', '蒸臉機', '個人置物櫃', 'Wi-Fi'],
  },
];

export const DEMO_SPACE_IDS = FIXTURES.map((_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);

const PROFESSIONALS = [
  { slug: 'demo-pro-aurora', name: 'Demo Professional Aurora', city: '台北市', district: '大安區', specialty: '臉部護膚', service: 'Sample facial treatment', price: 1400 },
  { slug: 'demo-pro-birch', name: 'Demo Professional Birch', city: '台北市', district: '大安區', specialty: '美睫', service: 'Sample lash extensions', price: 1600 },
  { slug: 'demo-pro-coral', name: 'Demo Professional Coral', city: '台北市', district: '中山區', specialty: '美甲', service: 'Sample manicure', price: 900 },
  { slug: 'demo-pro-delta', name: 'Demo Professional Delta', city: '新北市', district: '板橋區', specialty: '霧眉', service: 'Sample brow styling', price: 1200 },
  { slug: 'demo-pro-ember', name: 'Demo Professional Ember', city: '台中市', district: '西屯區', specialty: '按摩', service: 'Sample massage session', price: 1800 },
];

function createSpaces(): Space[] {
  return FIXTURES.map((f, i) => ({
    id: DEMO_SPACE_IDS[i]!,
    title: f.title,
    description: 'A fictional workspace created for this demonstration. It is not a real listing.',
    city: f.city,
    district: f.district,
    spaceType: f.type,
    isFullyPrivate: f.type === 'PRIVATE_ROOM',
    hourlyRate: f.hourly,
    halfDayRate: f.hourly * 3.5,
    fullDayRate: f.hourly * 6,
    minimumHours: 2,
    maxCapacity: f.type === 'PRIVATE_ROOM' ? 2 : 4,
    equipment: [...f.equipment],
    recommendedServices: [...f.services],
    prohibitedServices: ['紋繡'],
    cameraDisclosureStatus: i % 2 === 0 ? 'NONE' : 'ENTRANCE_ONLY',
    coverPhotoUrl: null,
    photos: [],
    roomScanUrl: null,
    ratingAvg: 4.5 + (i % 5) / 10,
    ratingCount: 40 - i * 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
  }));
}

function createBeauticians(): Beautician[] {
  return PROFESSIONALS.map((p, i) => ({
    id: `00000000-0000-4000-8000-${String(101 + i).padStart(12, '0')}`,
    slug: p.slug,
    displayName: p.name,
    bio: 'A fictional beauty professional created for this demonstration.',
    specialties: [p.specialty],
    licenses: [],
    yearsExperience: i + 2,
    serviceArea: { city: p.city, district: p.district },
    ratingAvg: 4.6,
    ratingCount: 20 - i * 2,
    services: [
      { name: p.service, category: p.specialty, price: p.price, durationMin: 60, description: 'Sample service with a fictional price.' },
      { name: `${p.service} (extended)`, category: p.specialty, price: p.price + 600, durationMin: 90, description: 'Longer sample session.' },
    ],
    serviceCount: 2,
    portfolioUrls: [],
    portfolioPreviewUrl: null,
    socialLinks: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  }));
}

/** Fully offline provider. All listings, profiles and prices are synthetic. */
export class MockMarketplaceProvider implements MarketplaceProvider {
  private readonly spaces = createSpaces();
  private readonly beauticians = createBeauticians();

  constructor(private readonly now: Clock = () => new Date()) {}

  async listSpaces(): Promise<Space[]> {
    return structuredClone(this.spaces);
  }

  async getSpace(id: string): Promise<Space | null> {
    const space = this.spaces.find((s) => s.id === id);
    return space ? structuredClone(space) : null;
  }

  async listBeauticians(): Promise<Beautician[]> {
    return structuredClone(this.beauticians).map((b) => ({ ...b, services: b.services.slice(0, 3) }));
  }

  async getBeautician(ref: string): Promise<{ beautician: Beautician; complete: boolean } | null> {
    const beautician = this.beauticians.find((b) => (b.slug ?? b.id) === ref);
    return beautician ? { beautician: structuredClone(beautician), complete: true } : null;
  }

  async getAvailability(spaceId: string, from: string, to: string) {
    const index = this.spaces.findIndex((s) => s.id === spaceId);
    const space = this.spaces[index];
    const fixture = FIXTURES[index];
    if (!space || !fixture) return { kind: 'not_found' as const };
    if (fixture.availability === 'not_open') return { kind: 'not_open' as const };

    const today = taipeiNow(this.now()).date;
    const maxDate = addDays(today, MAX_ADVANCE_DAYS);
    if (
      !isValidDate(from) || !isValidDate(to) ||
      from < addDays(today, -1) || to < from || to > maxDate
    ) {
      return { kind: 'invalid_range' as const };
    }

    const days: AvailabilityDay[] = dateList(from, to).map((date) => {
      if (weekday(date) === fixture.closedOn) {
        return { date, isOpen: false, openTime: null, closeTime: null, bookedSlots: [], blockedSlots: [] };
      }
      const patterns = [
        { booked: [['10:00', '12:00']], blocked: [['19:00', '20:00']] },
        { booked: [['12:00', '14:00'], ['16:00', '17:00']], blocked: [] },
        { booked: [['11:00', '13:00'], ['12:00', '15:00']], blocked: [['18:00', '20:00']] },
        { booked: [['15:00', '20:00']], blocked: [] },
      ];
      const pattern = patterns[index % patterns.length]!;
      const toSlot = ([startTime, endTime]: string[]) => ({ startTime: startTime!, endTime: endTime! });
      return {
        date,
        isOpen: true,
        openTime: '10:00',
        closeTime: '20:00',
        bookedSlots: pattern.booked.map(toSlot),
        blockedSlots: pattern.blocked.map(toSlot),
      };
    });
    return { kind: 'ok' as const, minBookingHours: space.minimumHours, maxDate, days };
  }
}
