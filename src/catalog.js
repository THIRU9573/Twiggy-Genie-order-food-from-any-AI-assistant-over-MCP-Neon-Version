import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const dataset = name => JSON.parse(readFileSync(
  new URL(`../twiggy_genie_v1/${name}.json`, import.meta.url), 'utf8'
));
export function buildCatalog(sourceRestaurants, dishes) {
  const restaurants = sourceRestaurants.map(({ description, ...restaurant }) => restaurant);
  return {
    restaurants, dishes, restaurantById: new Map(restaurants.map(r => [r.id, r])),
    dishById: new Map(dishes.map(d => [d.id, d])),
    dishNames: [...new Set(dishes.map(d => normalize(d.name.split(' (')[0])))].sort((a, b) => b.length - a.length),
    cuisines: [...new Set(restaurants.map(r => r.cuisine))]
  };
}
const centers = {
  Bengaluru: [12.972, 77.595], Mumbai: [19.076, 72.878], Delhi: [28.614, 77.209],
  Hyderabad: [17.385, 78.487], Chennai: [13.083, 80.271], Pune: [18.520, 73.857]
};
export const cities = Object.keys(centers);
export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergenNames = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'shellfish', 'soy'];
export const normalize = s => s.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
export const bundledCatalog = buildCatalog(dataset('restaurants'), dataset('dishes'));
export const { restaurants, dishes, restaurantById, dishById } = bundledCatalog;
export const allergens = z.array(z.string().trim().min(1).max(60)).max(30)
  .transform(values => [...new Set(values.map(value => {
    const name = normalize(value);
    return ({
      peanuts: 'peanut', groundnuts: 'peanut', 'tree nuts': 'tree_nut', 'tree nut': 'tree_nut',
      eggs: 'egg', milk: 'dairy', lactose: 'dairy', wheat: 'gluten', soya: 'soy',
      prawns: 'shellfish', shrimp: 'shellfish', cashew: 'tree_nut', almonds: 'tree_nut'
    })[name] ?? name;
  }))]);
export const constraints = {
  diet: diet.optional(), allergens: allergens.optional(),
  max_total: z.number().int().positive().optional(),
  max_eta: z.number().int().positive().optional()
};
export const profileSchema = z.object({
  city: z.string().trim().transform((value, ctx) => {
    const city = cities.find(c => normalize(c) === normalize(value));
    if (city) return city;
    ctx.addIssue({ code: 'custom', message: 'Choose a supported city.' });
    return z.NEVER;
  }),
  address: z.string().trim().max(300).default(''),
  diet, allergens: allergens.default([]), budget: z.number().int().min(1).max(100000).default(500),
  coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional()
});
const inferredAllergens = {
  shellfish: /\b(prawn|shrimp|lobster|crab|shellfish)s?\b/i,
  egg: /\beggs?\b/i, peanut: /\b(peanut|groundnut)s?\b/i,
  dairy: /\b(paneer|butter|cheese|milk|cream|ghee|curd|lassi)\b/i,
  tree_nut: /\b(cashew|almond|walnut|pistachio)s?\b/i, soy: /\b(tofu|soy|soya)\b/i
};
export function dishAllergens(dish) {
  const inferred = Object.entries(inferredAllergens).filter(([, pattern]) => pattern.test(dish.name)).map(([name]) => name);
  return [...new Set([...dish.allergens, ...inferred, ...(dish.veg_type === 'egg' ? ['egg'] : [])])];
}
export function allowed(dish, profile, requested = {}) {
  const avoid = [...profile.allergens, ...(requested.allergens ?? [])];
  if (avoid.some(name => !allergenNames.includes(name))) return false;
  const fits = value => value === 'nonveg' || !value ||
    (value === 'eggetarian' ? dish.veg_type !== 'nonveg' :
      dish.veg_type === 'veg' && (value !== 'jain' || dish.jain_friendly));
  return fits(profile.diet) && fits(requested.diet) &&
    !dishAllergens(dish).some(a => avoid.includes(a));
}
export function eta(dish, restaurant, profile) {
  const [lat, lng] = profile.coordinates ? [profile.coordinates.lat, profile.coordinates.lng] : centers[profile.city];
  const rad = value => value * Math.PI / 180;
  const a = Math.sin(rad(restaurant.lat - lat) / 2) ** 2 +
    Math.cos(rad(lat)) * Math.cos(rad(restaurant.lat)) * Math.sin(rad(restaurant.lng - lng) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
  return dish.prep_minutes + Math.ceil(3 + km * 2.4);
}
export const dishView = (dish, restaurant, profile) => ({
  ...dish, allergens: dishAllergens(dish), eta_minutes: eta(dish, restaurant, profile)
});
