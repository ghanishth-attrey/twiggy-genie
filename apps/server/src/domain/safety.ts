import type { Dish, Restaurant } from './catalogue.ts';
import { DomainError, type ErrorCode } from './errors.ts';
import { type Allergen, DIETS, type Diet, type Profile } from './profile.ts';

/** What a particular order must respect: the profile, plus anything stricter said in the conversation. */
export interface Rules {
  diet: Diet;
  allergens: Allergen[];
  city: Profile['city'];
  /** The part that is not in the profile but was said in chat, so a refusal can say where it comes from. */
  fromChat?: Spoken;
}
export interface Spoken {
  diet?: Diet | null;
  allergens?: Allergen[];
}
export interface Problem {
  code: ErrorCode;
  reason: string;
}

/** Extra rules can only tighten. There is no argument that loosens the profile. */
export function tighten(profile: Pick<Profile, 'diet' | 'allergens' | 'city'>, extra: Spoken = {}): Rules {
  const diet = extra.diet && DIETS.indexOf(extra.diet) > DIETS.indexOf(profile.diet) ? extra.diet : profile.diet;
  return { diet, allergens: [...new Set([...profile.allergens, ...(extra.allergens ?? [])])], city: profile.city };
}

export function fitsDiet(dish: Pick<Dish, 'vegType' | 'jainFriendly'>, diet: Diet): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.vegType !== 'nonveg';
    case 'veg':
      return dish.vegType === 'veg';
    case 'jain':
      return dish.vegType === 'veg' && dish.jainFriendly;
  }
}

export const words = (list: readonly string[], and = 'and') => list.map(w => w.replace('_', ' ')).join(` ${and} `);
/** "sesame, mustard or kiwi" */
export const list = (items: readonly string[], last: string) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`;
const DIET_NAME: Record<Diet, string> = {
  nonveg: 'non-vegetarian',
  eggetarian: 'eggetarian',
  veg: 'vegetarian',
  jain: 'Jain',
};

/** Every reason this dish cannot be ordered, most serious first. Empty means it is allowed. */
export function problems(dish: Dish, restaurant: Restaurant, rules: Rules): Problem[] {
  const out: Problem[] = [];
  const hits = dish.allergens.filter(a => rules.allergens.includes(a));
  if (hits.length)
    out.push({
      code: 'ALLERGEN_BLOCKED',
      reason: `it contains ${words(hits)}, which this user ${hits.every(a => rules.fromChat?.allergens?.includes(a)) ? 'ruled out in chat' : 'must avoid'}`,
    });
  if (!fitsDiet(dish, rules.diet))
    out.push({
      code: 'DIET_BLOCKED',
      reason: `it does not fit a ${DIET_NAME[rules.diet]} diet${rules.fromChat?.diet ? ', which this user asked for in chat' : ''}`,
    });
  if (!restaurant.isOpen) out.push({ code: 'RESTAURANT_CLOSED', reason: `${restaurant.name} is closed` });
  if (restaurant.city !== rules.city)
    out.push({
      code: 'OUT_OF_AREA',
      reason: `${restaurant.name} is in ${restaurant.city} and this user is in ${rules.city}`,
    });
  return out;
}

export function assertOrderable(dish: Dish, restaurant: Restaurant, rules: Rules): void {
  const found = problems(dish, restaurant, rules);
  if (found[0])
    throw new DomainError(
      found[0].code,
      `${dish.name} (${dish.id}) can't be ordered: ${found.map(p => p.reason).join('; ')}.${found[0].reason.includes('in chat') ? ' If that was about somebody else, the user can take it off on the Twiggy website.' : ''}`,
      { dish_id: dish.id },
    );
}
