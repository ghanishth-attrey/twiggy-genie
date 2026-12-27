import type { Allergen, City } from './profile.ts';

export type VegType = 'veg' | 'egg' | 'nonveg';
export interface Restaurant {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  /**
   * Built from the cuisine and the city. We never show the restaurant's own text, because some of it is prompt
   * injection.
   */
  about: string;
  /** True when the original description said more than that, so the page can mention that we left it out. */
  textWithheld: boolean;
}
export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  price: number;
  prepMinutes: number;
  rating: number;
}
export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}
export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function toRestaurant(r: RawRestaurant): Restaurant {
  const about = `${r.cuisine} favourites in ${r.city}, cooked fresh.`;
  return {
    id: r.id,
    name: r.name,
    city: r.city as City,
    cuisine: r.cuisine,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
    about,
    textWithheld: r.description.trim() !== about,
  };
}

export function toDish(d: RawDish): Dish {
  const allergens = [...d.allergens] as Allergen[];
  // The dataset has no fish tag. All 93 Fish Fry dishes list no allergens at all.
  if (/\bfish\b/i.test(d.name) && !allergens.includes('fish')) allergens.push('fish');
  return {
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type as VegType,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens,
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  };
}

/** Small (3,000 dishes) and only read, so we keep it in memory and search never waits for the database. */
export class Catalogue {
  readonly restaurants: ReadonlyMap<string, Restaurant>;
  readonly dishes: ReadonlyMap<string, Dish>;
  private readonly menus = new Map<string, Dish[]>();

  constructor(restaurants: RawRestaurant[], dishes: RawDish[]) {
    this.restaurants = new Map(restaurants.map(r => [r.id, toRestaurant(r)]));
    this.dishes = new Map(dishes.map(d => [d.id, toDish(d)]));
    for (const d of this.dishes.values()) {
      const menu = this.menus.get(d.restaurantId);
      if (menu) menu.push(d);
      else this.menus.set(d.restaurantId, [d]);
    }
  }
  /** By id or by full name, since no two restaurants have the same name. */
  restaurant(id: string) {
    const wanted = id.trim().toUpperCase();
    return this.restaurants.get(wanted) ?? [...this.restaurants.values()].find(r => r.name.toUpperCase() === wanted);
  }
  dish(id: string) {
    return this.dishes.get(id.trim().toUpperCase());
  }
  menu(restaurantId: string) {
    return this.menus.get(restaurantId) ?? [];
  }
  inCity(city: City) {
    return [...this.restaurants.values()].filter(r => r.city === city);
  }
}
