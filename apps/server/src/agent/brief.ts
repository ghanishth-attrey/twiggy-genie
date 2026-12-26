import type { z } from 'zod';
import type { Json } from '../domain/json.ts';
import { inr } from '../domain/money.ts';
import { clock } from '../domain/time.ts';
import type { OperationName, operations } from '../operations.ts';

/**
 * What the model reads from each tool result. Two reasons not to pass results through untouched:
 * the free plans count tokens, and Google may read free-plan traffic, so addresses and confirmation ids stay here.
 */
export type ToolName = Exclude<OperationName, 'place_order'>;
type Output<N extends OperationName> = z.output<(typeof operations)[N]['output']>;
type Dish = Output<'search_restaurants'>['picks'][number];

const VEG: Record<string, string> = { veg: 'veg', egg: 'has egg', nonveg: 'non-veg' };
/** "Each" is there because a model once read ₹92 as the price of three. */
const dish = (d: Omit<Dish, 'label'>, quantity = 1) =>
  `${d.dish_id} ${d.name} | ${d.restaurant_name} (${d.restaurant_id}) | ${inr(d.price)} each${quantity > 1 ? `, ${inr(d.price * quantity)} for ${quantity}` : ''} | ${d.eta_minutes} min | spice ${d.spice_level}/5 | rated ${d.rating} | ${VEG[d.veg_type]}${d.jain_friendly ? ', Jain' : ''}` +
  `${d.allergens.length ? ` | contains ${d.allergens.join(', ').replaceAll('_', ' ')}` : ''}${d.ordered_before ? ` | ordered ${d.ordered_before}× before` : ''}`;
type Item = Output<'view_cart'>['items'][number];
const items = (list: Item[]) =>
  list
    .map(
      i =>
        `${i.quantity} × ${i.name} (${i.dish_id})${i.for ? ` for ${i.for}` : ''} ${inr(i.line_total)}${i.spice_level === undefined ? '' : `, spice ${i.spice_level}/5`}`,
    )
    .join('; ');
const cart = (c: Output<'view_cart'>) => [
  c.items.length
    ? `Cart from ${c.restaurant_name} (${c.restaurant_id}): ${items(c.items)}. Total ${inr(c.total)}, about ${c.eta_minutes} min.`
    : 'The cart is empty.',
  ...c.warnings,
];
const order = (o: Output<'track_order'>) => [
  `Order ${o.order_id} from ${o.restaurant_name}: ${o.status}. ${o.message}`,
  `${items(o.items)}. Total ${inr(o.total)}. ${o.can_cancel ? 'Can still be cancelled.' : 'Can no longer be cancelled.'}`,
  ...(o.also_running ?? []).map(
    r =>
      `Also on its way: order ${r.order_id} from ${r.restaurant_name}, ordered at ${clock(r.placed_at)}: ${r.food}. ${r.status}, about ${r.minutes_left} min to go. ${r.can_cancel ? 'Can still be cancelled.' : 'Can no longer be cancelled.'}`,
  ),
];

const BRIEFS: { [N in ToolName]: (r: Output<N>) => string[] } = {
  search_restaurants: r => {
    const picked = new Set(r.picks.map(p => p.dish_id)),
      more = r.restaurants
        .flatMap(x => x.dishes)
        .filter(d => !picked.has(d.dish_id))
        .slice(0, 8),
      show = (d: Omit<Dish, 'label'>) => dish(d, Number(r.applied.quantity ?? 1));
    const out = Object.entries(r.excluded)
      .filter(([why, n]) => n > 0 && why !== 'over_budget') // the message says that one
      .map(([why, n]) => `${n} for ${why === 'allergen' ? 'allergies' : why === 'closed' ? 'closed kitchens' : why}`);
    return [
      r.message,
      ...(out.length ? [`Left out: ${out.join(', ')}.`] : []),
      ...(r.picks.length ? ['Shown to the user as cards:', ...r.picks.map(p => `[${p.label}] ${show(p)}`)] : []),
      ...(more.length ? ['Also available:', ...more.map(show)] : []),
      ...(r.alternatives.length ? ['Safe alternatives, NOT what was asked for:', ...r.alternatives.map(show)] : []),
    ];
  },
  get_menu: r => {
    const blocked = r.dishes.filter(d => !d.orderable);
    return [
      `${r.name} (${r.restaurant_id}), ${r.cuisine}, rated ${r.rating}. ${r.message}`,
      ...r.dishes.filter(d => d.orderable).map(d => dish(d)),
      ...(r.orderable && blocked.length
        ? ['Not for this user:', ...blocked.map(d => `${d.name}: ${d.blocked_because}`)]
        : []),
    ];
  },
  add_to_cart: r => [r.message, ...cart(r)],
  view_cart: cart,
  preview_order: r => [
    `Preview ready and shown to the user: ${items(r.items)} from ${r.restaurant_name}. Total ${inr(r.total)}, about ${r.eta_minutes} min.`,
    ...r.warnings,
    'Not ordered. Twiggy now asks the user to confirm, so do not ask yourself.',
  ],
  track_order: order,
  cancel_order: order,
};
export const brief = (name: ToolName, result: unknown): string =>
  (BRIEFS[name] as (r: unknown) => string[])(result).join('\n');

/* ---------- the readable trace ---------- */
const about = (i: Record<string, unknown>) => {
  const what =
    [i.spice, i.diet, i.cuisine, i.query]
      .filter(v => typeof v === 'string' && v)
      .join(' ')
      .slice(0, 80) || 'something good';
  return `${what}${i.max_price ? ` under ${inr(Number(i.max_price))}` : ''}${i.max_eta_minutes ? ` within ${i.max_eta_minutes} minutes` : ''}`;
};
const STARTING: Record<OperationName, (input: Record<string, unknown>) => string> = {
  search_restaurants: i => `Looking for ${about(i)}`,
  get_menu: () => 'Reading the menu',
  add_to_cart: i => (i.replaces ? 'Swapping a dish' : i.quantity === 0 ? 'Taking a dish out' : 'Updating your cart'),
  view_cart: () => 'Checking your cart',
  preview_order: () => 'Checking price, allergies and delivery time',
  place_order: () => 'Placing your order',
  track_order: () => 'Finding your order',
  cancel_order: () => 'Cancelling your order',
};
/** Why a step did not work, for the person reading along. A mistake in how the AI called a tool is of no use to them. */
export const failed = (code: string, text: string) =>
  code === 'INTERNAL'
    ? 'That did not work on our side'
    : code === 'INVALID_INPUT' && /: (?:Invalid|Expected|Too (?:big|small)|Unrecognized|Required)|valid JSON/.test(text)
      ? 'That was asked in the wrong way, so it did nothing'
      : text.split('\n')[0]!.replace(/^[A-Z_]+: /, '');
export const starting = (name: string, input: Record<string, unknown>) =>
  STARTING[name as OperationName]?.(input) ?? 'Thinking';
export function finished(name: OperationName, r: Json): string {
  switch (name) {
    case 'search_restaurants': {
      const { allergen, diet, closed, over_budget } = r.excluded,
        out = [
          allergen && `${allergen} for allergies`,
          diet && `${diet} for diet`,
          closed && `${closed} closed`,
          over_budget && `${over_budget} over your usual budget`,
        ].filter(Boolean);
      return `${r.total_matches ? `Found ${r.total_matches} ${r.total_matches === 1 ? 'dish' : 'dishes'}` : 'No exact match'}${out.length ? `, left out ${out.join(', ')}` : ''}`;
    }
    case 'get_menu':
      return `Read the menu at ${r.name}`;
    case 'add_to_cart':
      return String(r.message).split(' Total ₹')[0]!;
    case 'view_cart':
      return r.item_count ? `Your cart comes to ${inr(r.total)}` : 'Your cart is empty';
    case 'preview_order':
      return `Checked: ${inr(r.total)}, about ${r.eta_minutes} minutes`;
    case 'place_order':
      return `Order ${r.order_id} placed`;
    default:
      return r.message;
  }
}
