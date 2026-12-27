import { DomainError } from './errors.ts';

export const DIETS = ['nonveg', 'eggetarian', 'veg', 'jain'] as const;
export type Diet = (typeof DIETS)[number];
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export type City = (typeof CITIES)[number];
/** The seven tags in the dataset, plus fish, which we work out because the dataset never tags it. */
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Used when a user only gives a city. These are central points, so delivery times are fair to every kitchen. */
export const CITY_CENTRE: Record<City, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: 'MG Road, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, address: 'Kurla, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, address: 'Connaught Place, Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: 'Koti, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, address: 'Park Town, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, address: 'Shivajinagar, Pune' },
};

export interface Profile {
  diet: Diet;
  allergens: Allergen[];
  /** Allergens the user named that no menu lists, such as sesame. We can't check these, so we say so. */
  unverifiedAllergens: string[];
  city: City;
  address: string;
  lat: number;
  lng: number;
  budget: number | null;
}

const key = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}]+/gu, ' ')
    .trim();

const DIET_WORDS: Record<string, Diet> = {
  veg: 'veg',
  vegetarian: 'veg',
  'pure veg': 'veg',
  vegan: 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  'non veg': 'nonveg',
  'non vegetarian': 'nonveg',
  nonvegetarian: 'nonveg',
  omnivore: 'nonveg',
  any: 'nonveg',
  everything: 'nonveg',
  none: 'nonveg',
};
const CITY_WORDS: Record<string, City> = {
  bangalore: 'Bengaluru',
  bengaluru: 'Bengaluru',
  bombay: 'Mumbai',
  mumbai: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  madras: 'Chennai',
  chennai: 'Chennai',
  poona: 'Pune',
  pune: 'Pune',
};
/** English, Hinglish and Hindi names for the things people avoid. */
const NAMES: Record<Allergen, string> = {
  peanut: 'peanut groundnut moongfali mungfali moongphali singdana मूंगफली मूँगफली',
  tree_nut: 'cashew almond pistachio pista walnut hazelnut kaju badam akhrot काजू बादाम पिस्ता अखरोट',
  dairy:
    'dairy milk lactose paneer cheese butter cream curd yogurt yoghurt ghee doodh dahi malai makhan दूध दही घी मक्खन मलाई',
  gluten: 'gluten wheat maida atta gehu गेहूं गेहूँ मैदा',
  soy: 'soy soya soybean सोया',
  egg: 'egg anda ande अंडा अंडे अण्डा',
  shellfish: 'shellfish prawn shrimp crab lobster crustacean jhinga kekda झींगा केकड़ा',
  fish: 'fish machli machhli macchi मछली',
};
const ALLERGEN_WORDS: Record<string, Allergen[]> = {
  'tree nut': ['tree_nut'],
  nut: ['peanut', 'tree_nut'],
  'dry fruit': ['tree_nut'],
  seafood: ['shellfish', 'fish'],
  ...Object.fromEntries(
    Object.entries(NAMES).flatMap(([allergen, names]) => names.split(' ').map(name => [name, [allergen as Allergen]])),
  ),
};
export const ALLERGEN_NAMES = Object.keys(ALLERGEN_WORDS);

/** Returns undefined for a word we don't track. */
export function allergenFor(word: string): Allergen[] | undefined {
  const k = key(word).replace(/ (allergy|allergies|free|products?)$/, '');
  return ALLERGEN_WORDS[k] ?? ALLERGEN_WORDS[k.replace(/s$/, '')];
}

export function normaliseAllergens(input: unknown): { allergens: Allergen[]; unverified: string[] } {
  const words = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[,;]/) : [];
  const allergens = new Set<Allergen>(),
    unverified = new Set<string>();
  for (const word of words) {
    const k = key(word);
    if (!k || k === 'none' || k === 'no' || k === 'nil') continue;
    const known = allergenFor(k);
    if (known) known.forEach(a => allergens.add(a));
    else unverified.add(k.slice(0, 40));
  }
  return { allergens: ALLERGENS.filter(a => allergens.has(a)), unverified: [...unverified].slice(0, 20) };
}

/**
 * Reads a diet the way people write it, like "vegetarian", "vegan" or "veg, dairy-free".
 * The menus don't know vegan. The closest rule is vegetarian without dairy, so every caller has to use the allergens
 * too.
 */
export function readDiet(input: unknown): { diet?: Diet; vegan?: boolean; allergens: Allergen[] } {
  const allergens = new Set<Allergen>();
  const rest = ` ${key(input)} `
    .replace(
      / (?:no|without) (tree nuts?|\S+)(?= )| (tree nut|\S+) free(?= )/g,
      (all, without?: string, free?: string) => {
        const found = allergenFor(without ?? free!);
        found?.forEach(a => allergens.add(a));
        return found ? ' ' : all;
      },
    )
    .replace(/ (?:and|with|only|strict|strictly|food|diet)(?= )/g, '')
    .trim();
  if (!rest && allergens.size) return { allergens: [...allergens] };
  const diet = DIET_WORDS[rest];
  if (!diet)
    throw new DomainError(
      'INVALID_INPUT',
      `diet must be one of: ${DIETS.join(', ')}, vegan. Allergies go in the list of allergens.`,
    );
  const vegan = rest === 'vegan';
  if (vegan) allergens.add('dairy');
  return { diet, vegan, allergens: [...allergens] };
}

export function normaliseCity(input: unknown): City {
  const city = CITY_WORDS[key(input)];
  if (!city) throw new DomainError('INVALID_INPUT', `Twiggy delivers in ${CITIES.join(', ')}.`);
  return city;
}

/**
 * Turns whatever a client sends into a profile. It accepts spelling mistakes, but it never ignores a safety rule
 * quietly.
 */
export function parseProfile(raw: Record<string, unknown>, base?: Profile): Profile {
  const stated = raw.diet == null ? undefined : readDiet(raw.diet),
    diet = stated?.diet ?? base?.diet ?? 'nonveg';
  let { allergens, unverified } =
    raw.allergens == null
      ? { allergens: base?.allergens ?? [], unverified: base?.unverifiedAllergens ?? [] }
      : normaliseAllergens(raw.allergens);
  if (stated?.allergens.length)
    allergens = ALLERGENS.filter(a => stated.allergens.includes(a) || allergens.includes(a));

  const city = raw.city == null ? (base?.city ?? 'Bengaluru') : normaliseCity(raw.city);
  const moved = city !== base?.city,
    centre = CITY_CENTRE[city];
  const coord = (v: unknown, limit: number) =>
    typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : undefined;
  const lat = coord(raw.lat, 90),
    lng = coord(raw.lng, 180);
  const address = typeof raw.address === 'string' && raw.address.trim() ? raw.address.trim().slice(0, 200) : undefined;

  let budget = base?.budget ?? null;
  if (raw.budget !== undefined) {
    const n = raw.budget === null || raw.budget === '' ? null : Number(raw.budget);
    if (n !== null && !(n >= 0 && n <= 1_000_000))
      throw new DomainError('INVALID_INPUT', 'budget must be a number of rupees, up to 1000000.');
    budget = n === null ? null : Math.round(n);
  }
  const here = lat !== undefined && lng !== undefined;
  return {
    diet,
    allergens,
    unverifiedAllergens: unverified,
    city,
    budget,
    address: address ?? (moved ? centre.address : base!.address),
    lat: here ? lat : moved ? centre.lat : base!.lat,
    lng: here ? lng : moved ? centre.lng : base!.lng,
  };
}
