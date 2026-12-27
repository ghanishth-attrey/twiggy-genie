import { loadCart } from './cart.ts';
import type { Ctx } from './context.ts';
import type { Json } from './json.ts';
import { type Meal, pastFood } from './orders.ts';
import { CITY_CENTRE, type City } from './profile.ts';
import { card, type DishCard, type SearchInput, search } from './search.ts';
import { type Slot, slotAt } from './time.ts';

/** Suggestions based on the time, the weather in the user's city and what they liked before. */
export interface Weather {
  celsius: number;
  sky: 'rain' | 'hot' | 'cold' | 'mild';
  say: string;
}

const MINUTE = 60_000;
/**
 * Two free sources that need no key, asked in this order. Open-Meteo counts requests per address, and free hosts
 * share
 * theirs with other apps, so it often refuses Render. MET Norway wants places outside the Nordics to be kept for
 * three hours.
 */
const SOURCES = [
  {
    name: 'Open-Meteo',
    keepMs: 30 * MINUTE,
    url: (lat: number, lng: number) =>
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`,
    read: ({ current }: Json) => ({
      celsius: current.temperature_2m,
      wet: current.precipitation > 0 || current.weather_code >= 51,
    }),
  },
  {
    name: 'MET Norway',
    keepMs: 180 * MINUTE,
    url: (lat: number, lng: number) =>
      `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lng}`,
    read: ({ properties }: Json) => {
      const { instant, next_1_hours: next } = properties.timeseries[0].data;
      return {
        celsius: instant.details.air_temperature,
        wet: next?.details.precipitation_amount > 0 || /rain|sleet|snow/.test(next?.summary.symbol_code ?? ''),
      };
    },
  },
];

/** We send the middle of the city and never the user's address, and we don't wait long for an answer. */
export function weatherFrom(request: typeof fetch = fetch, now = Date.now): Ctx['weather'] {
  const cache = new Map<City, { until: number; weather: Promise<Weather | null> }>();
  const ask = async (city: City): Promise<{ weather: Weather | null; keepMs: number }> => {
    const { lat, lng } = CITY_CENTRE[city];
    for (const source of SOURCES) {
      try {
        const res = await request(source.url(lat, lng), {
          headers: { 'user-agent': 'food-ordering-demo/1.0' },
          signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        const read = source.read(await res.json()),
          celsius = Math.round(read.celsius);
        if (!Number.isFinite(celsius)) throw new Error('sent no temperature');
        const sky = read.wet ? 'rain' : celsius >= 32 ? 'hot' : celsius <= 18 ? 'cold' : 'mild';
        return {
          keepMs: source.keepMs,
          weather: {
            celsius,
            sky,
            say: `${celsius}°${sky === 'rain' ? ' and raining' : sky === 'hot' ? ' and hot' : sky === 'cold' ? ' and chilly' : ''}`,
          },
        };
      } catch (error) {
        console.warn(`Weather: ${source.name} ${(error as Error).message}`);
      }
    }
    return { weather: null, keepMs: MINUTE }; // try again soon
  };
  return city => {
    const kept = cache.get(city);
    if (kept && kept.until > now()) return kept.weather;
    const asked = ask(city),
      entry = { until: now() + MINUTE, weather: asked.then(a => a.weather) };
    cache.set(city, entry);
    void asked.then(a => {
      entry.until = now() + a.keepMs;
    });
    return entry.weather;
  };
}

const GREETING: Record<Slot, string> = {
  breakfast: 'Good morning',
  lunch: 'Good afternoon',
  snack: 'Good evening',
  dinner: 'Good evening',
  late: 'Up late',
};

type Idea = [title: string, ...options: SearchInput[]];
const dishes = (...names: string[]): SearchInput[] => names.map(query => ({ query }));
const BY_WEATHER: Record<Weather['sky'], Idea[]> = {
  rain: [
    [
      'Hot and crisp for the rain',
      ...dishes('vada pav', 'medu vada', 'pav bhaji', 'manchurian', 'chicken roll'),
      { spice: 'hot' },
    ],
  ],
  hot: [['Light for the heat', ...dishes('fruit custard', 'salad', 'idli', 'lemon rice'), { spice: 'mild' }]],
  cold: [
    ['Warming for the cold', ...dishes('dal makhani', 'khichdi', 'butter masala', 'rogan josh'), { spice: 'medium' }],
  ],
  mild: [],
};
const BY_HOUR: Record<Slot, Idea[]> = {
  breakfast: [
    ['A proper breakfast', ...dishes('idli', 'upma', 'masala dosa', 'aloo paratha', 'medu vada')],
    ['Something to start the day', { spice: 'mild', sort: 'fastest' }],
  ],
  lunch: [
    ['A full lunch', ...dishes('thali', 'biryani', 'chole bhature'), { sort: 'rating' }],
    ['Quick, between things', { sort: 'fastest' }],
  ],
  snack: [
    [
      'Evening chaat',
      ...dishes('pani puri', 'bhel puri', 'dabeli', 'sprouts chaat', 'vada'),
      { cuisine: 'Street Food' },
    ],
    ['Small and cheap', { sort: 'cheapest' }],
  ],
  dinner: [
    ['A good dinner', ...dishes('biryani', 'butter chicken', 'kadai paneer', 'dal makhani'), { sort: 'rating' }],
    ['On your table soonest', { sort: 'fastest' }],
  ],
  late: [
    ['Here soonest', { sort: 'fastest' }],
    ['A late bite', ...dishes('roll', 'noodles', 'fried rice', 'paratha'), { sort: 'cheapest' }],
  ],
};
const ALWAYS: Idea[] = [
  ['Something sweet', { cuisine: 'Desserts' }],
  ['Best rated near you', { sort: 'rating' }],
  ['Turn up the heat', { spice: 'hot' }],
];

export async function moment(ctx: Ctx, userId: string) {
  const [cart, { favourites, times }] = await Promise.all([loadCart(ctx, ctx.db, userId), pastFood(ctx, userId)]),
    slot = slotAt(ctx.now()),
    weather = await ctx.weather(cart.profile.city);
  /** `meal` is set when the usual is more than one plate. It holds everything one tap should add. */
  const ideas: {
      title: string;
      dish: DishCard;
      meal?: { dish_id: string; name: string; quantity: number }[];
      price: number;
    }[] = [],
    used = new Set<string>(),
    base = (name: string) => name.replace(/ \(.*\)$/, '');
  const offer = (title: string, dish: DishCard | undefined, usual: Meal = []) => {
    if (dish && ideas.length < 4 && !used.has(base(dish.name))) {
      used.add(base(dish.name));
      const meal = usual.map(m => ({ dish_id: m.dish.id, name: m.dish.name, quantity: m.quantity })),
        plates = usual.reduce((n, m) => n + m.quantity, 0);
      ideas.push({
        title,
        dish,
        price: plates > 1 ? usual.reduce((n, m) => n + m.dish.price * m.quantity, 0) : dish.price,
        ...(plates > 1 && { meal }),
      });
      return true;
    }
    return false;
  };
  // Every idea goes through the normal search, so none of them can break this user's rules.
  // An idea with a title like "soonest" or "best rated" only offers the winner, so the title is always true.
  const find = (input: SearchInput): DishCard[] => {
    const r = search(ctx.catalogue, cart.profile, cart.extra, input, times);
    return input.sort ? r.restaurants.slice(0, 1).flatMap(x => x.dishes.slice(0, 1)) : r.picks;
  };
  // Search shows more expensive dishes when nothing fits the usual budget. That is fine as an answer, but not as an
  // idea.
  const { budget } = cart.profile,
    fits = (dish: DishCard) => budget === null || dish.price <= budget;

  // The usual kitchen may be closed. Then we take the next thing they like and a title that is still true.
  const n = favourites.findIndex(([main]) => main && !main.why),
    [main, ...rest] = favourites[n] ?? [];
  if (main)
    offer(
      n ? 'You like this too' : 'Your usual',
      card(main.dish, main.restaurant, cart.profile, times.get(main.dish.id)),
      [main, ...rest.filter(m => !m.why)],
    );
  for (const [title, ...options] of [...(weather ? BY_WEATHER[weather.sky] : []), ...BY_HOUR[slot], ...ALWAYS])
    for (const option of options) if (find(option).some(d => fits(d) && offer(title, d))) break;
  if (!ideas.length) offer('Costs least near you', find({ sort: 'cheapest' })[0]);
  return { greeting: GREETING[slot], slot, city: cart.profile.city, weather, ideas };
}
