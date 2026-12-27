export { toYou } from '../../server/src/agent/spoken.ts';
export { inr } from '../../server/src/domain/money.ts';
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const list = (items: readonly string[], last = 'and') =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`;
export const DIETS = { nonveg: 'Everything', eggetarian: 'Veg and eggs', veg: 'Vegetarian', jain: 'Jain' } as const;
export const ALLERGENS = {
  peanut: 'Peanuts',
  tree_nut: 'Tree nuts',
  dairy: 'Dairy',
  gluten: 'Gluten',
  soy: 'Soy',
  egg: 'Eggs',
  shellfish: 'Shellfish',
  fish: 'Fish',
} as const;
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export const day = (date: string) => new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });
export const clock = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
/** What goes on the tiffin. One short name, the way people have it engraved. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
export const HEAT = ['No heat', 'Mild', 'Gentle heat', 'Medium hot', 'Hot', 'Very hot'];
export const allergen = (key: string) => (ALLERGENS[key as keyof typeof ALLERGENS] ?? key).toLowerCase();
/** "vegetarian food only and no peanuts" */
export const rulesIn = ({ diet, allergens }: { diet: string | null; allergens: string[] }) =>
  list([
    ...(diet
      ? [`${{ jain: 'Jain', veg: 'vegetarian', eggetarian: 'vegetarian and egg' }[diet] ?? diet} food only`]
      : []),
    ...(allergens.length ? [`no ${list(allergens.map(allergen), 'or')}`] : []),
  ]);
export const STAGES = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Cooking',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
} as const;
export const still = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
export const phone = () => matchMedia('(max-width:860px)').matches;
/** "12 with dairy, 4 outside your diet and 2 from closed kitchens" */
export const leftOut = (x: { allergen: number; diet: number; closed: number; over_budget: number } | undefined) =>
  !x
    ? ''
    : list(
        [
          x.allergen && `${x.allergen} for allergies`,
          x.diet && `${x.diet} outside your diet`,
          x.closed && `${x.closed} from closed kitchens`,
          x.over_budget && `${x.over_budget} over your usual budget`,
        ].filter(v => typeof v === 'string'),
      );

let audio: AudioContext | undefined;
/** A small steel sound. Off until someone turns it on. */
export function clink(on: boolean, pitch = 1900, volume = 0.12) {
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(12);
  if (!on) return;
  audio ??= new AudioContext();
  for (const [k, gain] of [
    [1, 1],
    [2.76, 0.5],
    [5.4, 0.22],
  ] as const) {
    const o = audio.createOscillator(),
      g = audio.createGain(),
      t = audio.currentTime;
    o.frequency.value = pitch * k;
    g.gain.setValueAtTime(volume * gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5 / k);
    o.connect(g).connect(audio.destination);
    o.start(t);
    o.stop(t + 0.5);
  }
}
