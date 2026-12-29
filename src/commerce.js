import { createDatabase } from './database.js';
import { createCatalogLoader } from './postgres-catalog.js';
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  allowed, cities, constraints, dishView, eta, normalize, profileSchema
} from './catalog.js';

const scrypt = promisify(scryptCallback);
const digest = value => createHash('sha256').update(value).digest('hex');
export class Problem extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const limits = {
  ...constraints,
  min_spice: z.number().int().min(1).max(5).optional(),
  max_spice: z.number().int().min(1).max(5).optional(),
  min_price: z.number().nonnegative().optional(),
  max_price: z.number().positive().optional(),
  veg: z.boolean().optional()
};
const id = z.string().min(1).max(100);
const dietPriority = ['nonveg', 'eggetarian', 'veg', 'jain'];
function mergeRules(saved, requested, newCart = false) {
  const diet = dietPriority.findLast(value => value === saved.diet || value === requested.diet);
  const cap = field => {
    if (newCart && requested[field] !== undefined) return requested[field];
    if (saved[field] === undefined) return requested[field];
    return Math.min(saved[field], requested[field] ?? Infinity);
  };
  return { diet, allergens: [...new Set([...(saved.allergens ?? []), ...(requested.allergens ?? [])])],
    max_total: cap('max_total'), max_eta: cap('max_eta') };
}
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const restaurantSchema = z.object({
  id, name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(),
  lat: z.number(), lng: z.number(), is_open: z.boolean(), open_hours: z.string(), price_band: z.number()
});
const dishSchema = z.object({
  id, restaurant_id: id, name: z.string(), price: z.number(), rating: z.number(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(), spice_level: z.number(),
  allergens: z.array(z.string()), prep_minutes: z.number(), eta_minutes: z.number()
});
const cartFields = {
  items: z.array(dishSchema.extend({ quantity: z.number().int() })),
  total: z.number(), eta_minutes: z.number(), revision: z.number()
};
const orderFields = {
  ...cartFields, order_id: id, status: z.enum([...stages, 'CANCELLED']),
  placed_at: z.number(), address: z.string()
};
export const tools = {
  search_restaurants: {
    description: 'Find restaurants and matching dishes. An optional city is for browsing; orders still require the account’s delivery city.',
    input: { ...limits, city: z.enum(cities).optional(), query: z.string().max(160).optional(), cuisine: z.string().optional(),
      restaurant: z.string().optional(), min_rating: z.number().min(0).max(5).optional(),
      open_only: z.boolean().default(true), limit: z.number().int().min(1).max(20).default(10) },
    output: { restaurants: z.array(restaurantSchema.extend({ dishes: z.array(dishSchema), eta_minutes: z.number() })) }
  },
  get_menu: {
    description: 'Get a restaurant menu filtered by your diet and allergies.',
    input: { restaurant_id: id, ...limits }, output: { restaurant: restaurantSchema, dishes: z.array(dishSchema) }
  },
  add_to_cart: {
    description: 'Add a dish. Use mode set to change quantity, or replace_dish_id to swap atomically. Quantity 0 removes a dish in set mode. Cart limits persist until the cart is emptied. Use replace_cart with a new explicit limit to start a new cart with different price or ETA limits.',
    input: { dish_id: id, quantity: z.number().int().min(0).max(50).default(1),
      mode: z.enum(['add', 'set', 'replace_cart']).default('add'), replace_dish_id: id.optional(), ...constraints },
    output: cartFields
  },
  view_cart: { description: 'Read your current cart.', input: {}, output: cartFields },
  preview_order: {
    description: 'Review the cart and get a short-lived confirmation ID. Show the preview to the user and ask for explicit approval.',
    input: { ...constraints }, output: { ...cartFields, confirmation_id: id,
      expires_at: z.number(), requires_high_total_confirmation: z.boolean() }
  },
  place_order: {
    description: 'Only call after explicit user approval of the preview. Above ₹2,000, ask again separately before setting confirm_high_total.',
    input: { confirmation_id: id, confirm_high_total: z.boolean().default(false) }, output: orderFields
  },
  track_order: {
    description: 'Read your latest or specified order. Set usual to look up a favorite dish from your own delivered orders.',
    input: { order_id: id.optional(), usual: z.boolean().default(false) },
    output: { ...orderFields, usual_item: cartFields.items.element.optional() }
  },
  cancel_order: {
    description: 'Cancel your latest or specified order before it goes out for delivery.',
    input: { order_id: id.optional() }, output: orderFields
  }
};

export function createCommerce({ dbPath, databaseUrl = dbPath === undefined ? process.env.DATABASE_URL : undefined,
  now = Date.now, stageMs = 30000, confirmationMs = 300000 } = {}) {
  const db = createDatabase({ dbPath: dbPath ?? (process.env.DB_PATH || '.local/twiggy.sqlite'), databaseUrl });
  const loadCatalog = createCatalogLoader(db, Boolean(databaseUrl));
  let catalog;
  async function ready() {
    if (!catalog) {
      await db.ready();
      catalog = await loadCatalog();
    }
  }
  const { get, run, transaction } = db;
  async function issue(userId, ttl) {
    const token = randomBytes(32).toString('base64url');
    await run('INSERT INTO sessions VALUES (?, ?, ?)', digest(token), userId, now() + ttl);
    return { token };
  }
  const sessionMs = 7 * 86400000;
  const credentials = z.object({ email: z.email().max(254).transform(v => v.toLowerCase()),
    password: z.string().min(8).max(128) });
  async function signup(body) {
    const { email, password } = credentials.parse(body);
    const profile = profileSchema.parse(body.profile);
    if (!profile.address) throw new Problem('Enter your delivery address.');
    const salt = randomBytes(16).toString('hex');
    const key = await scrypt(password, salt, 64);
    return transaction(async () => {
      const userId = randomUUID();
      const inserted = await run('INSERT INTO users VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
        userId, email, salt, key.toString('hex'), JSON.stringify(profile));
      if (!inserted) throw new Problem('Email already registered.', 409);
      return { ...await issue(userId, sessionMs), profile };
    });
  }
  async function login(body) {
    const { email, password } = credentials.parse(body);
    const user = await get('SELECT * FROM users WHERE email = ?', email);
    const key = await scrypt(password, user?.salt ?? 'twiggy-login-fallback', 64);
    if (!user || !timingSafeEqual(key, Buffer.from(user.password, 'hex'))) throw new Problem('Invalid credentials.', 401);
    return { ...await issue(user.id, sessionMs), profile: JSON.parse(user.profile) };
  }
  function evalToken(body) {
    const profile = profileSchema.parse(body);
    return transaction(async () => {
      const id = randomUUID();
      await run('INSERT INTO users (id, profile) VALUES (?, ?)', id, JSON.stringify(profile));
      return issue(id, 86400000);
    });
  }
  async function authenticate(token) {
    const user = token && await get(`SELECT users.id, users.email, users.profile FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE token_hash = ? AND expires > ?`, digest(token), now());
    if (!user) throw new Problem('A valid bearer token is required.', 401);
    return { id: user.id, email: user.email, profile: JSON.parse(user.profile) };
  }
  async function cartRow(user) {
    const row = await get('SELECT lines, revision FROM carts WHERE user_id = ?', user.id);
    if (!row) return { lines: [], rules: {}, revision: 0 };
    const data = JSON.parse(row.lines);
    return Array.isArray(data) ? { lines: data, rules: {}, revision: row.revision }
      : { ...data, revision: row.revision };
  }
  function cartView(user, row) {
    const items = row.lines.map(({ id, quantity }) => {
      const dish = catalog.dishById.get(id);
      return { ...dishView(dish, catalog.restaurantById.get(dish.restaurant_id), user.profile), quantity };
    });
    return { items, total: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
      eta_minutes: Math.max(0, ...items.map(item => item.eta_minutes)), revision: row.revision };
  }
  async function saveCart(user, row) {
    await run(`INSERT INTO carts VALUES (?, ?, ?) ON CONFLICT(user_id)
      DO UPDATE SET lines = excluded.lines, revision = excluded.revision`,
    user.id, JSON.stringify({ lines: row.lines, rules: row.rules ?? {} }), row.revision);
    await run('DELETE FROM previews WHERE user_id = ?', user.id);
  }
  function validateCart(user, cart, rules) {
    for (const item of cart.items) {
      const restaurant = catalog.restaurantById.get(item.restaurant_id);
      if (!restaurant.is_open || restaurant.city !== user.profile.city) throw new Problem('Restaurant cannot deliver this order.');
      if (!allowed(item, user.profile, rules)) throw new Problem('This dish conflicts with your diet or allergens.');
    }
    if (rules.max_total && cart.total > rules.max_total) throw new Problem('Cart exceeds the requested budget.');
    if (rules.max_eta && cart.eta_minutes > rules.max_eta) throw new Problem('Cart exceeds the requested delivery time.');
  }
  function matches(d, r, user, args) {
    return allowed(d, user.profile, args) && (!args.veg || d.veg_type === 'veg') &&
      d.price >= (args.min_price ?? 0) &&
      d.price <= Math.min(args.max_price ?? Infinity, args.max_total ?? Infinity) &&
      d.spice_level >= (args.min_spice ?? 1) && d.spice_level <= (args.max_spice ?? 5) &&
      (!args.max_eta || eta(d, r, user.profile) <= args.max_eta);
  }
  function orderView(row) {
    return { ...JSON.parse(row.snapshot), order_id: row.id, placed_at: Number(row.placed),
      status: row.cancelled ? 'CANCELLED' : stages[Math.min(stages.length - 1, Math.floor((now() - row.placed) / stageMs))] };
  }
  async function order(user, orderId) {
    const row = orderId ? await get('SELECT * FROM orders WHERE user_id = ? AND id = ?', user.id, orderId)
      : await get('SELECT * FROM orders WHERE user_id = ? ORDER BY placed DESC, rowid DESC LIMIT 1', user.id);
    if (!row) throw new Problem('Order not found.', 404);
    return orderView(row);
  }
  async function orderHistory(user, { limit, offset }) {
    const rows = await db.all(`SELECT id, placed, snapshot, cancelled FROM orders WHERE user_id = ?
      ORDER BY placed DESC, rowid DESC LIMIT ? OFFSET ?`, user.id, limit + 1, offset);
    const orders = rows.slice(0, limit).map(row => {
      const { order_id, placed_at, status, items, total } = orderView(row);
      return { order_id, placed_at, status, total,
        first_item: items[0]?.name, item_count: items.reduce((sum, item) => sum + item.quantity, 0) };
    });
    return { orders, next_offset: rows.length > limit ? offset + limit : null };
  }
  async function usualOrder(user) {
    const rows = await db.all(`SELECT id, snapshot FROM orders WHERE user_id = ? AND cancelled = 0 AND placed <= ?
      ORDER BY placed DESC, rowid DESC LIMIT 30`, user.id, now() - stageMs * (stages.length - 1));
    const counts = new Map();
    for (const row of rows) {
      for (const item of JSON.parse(row.snapshot).items) {
        const dish = catalog.dishById.get(item.id);
        const restaurant = dish && catalog.restaurantById.get(dish.restaurant_id);
        if (!restaurant?.is_open || restaurant.city !== user.profile.city || !allowed(dish, user.profile)) continue;
        const candidate = counts.get(item.id) ?? { count: 0, orderId: row.id, item };
        candidate.count++;
        counts.set(item.id, candidate);
      }
    }
    const favorite = [...counts.values()].sort((a, b) => b.count - a.count)[0];
    if (!favorite) throw new Problem('No available favorites from delivered orders.', 404);
    return { ...await order(user, favorite.orderId), usual_item: favorite.item };
  }
  const actions = {
    search_restaurants(user, args) {
      const city = args.city ?? user.profile.city;
      const shopper = city === user.profile.city ? user : {
        ...user, profile: { ...user.profile, city, coordinates: undefined }
      };
      const found = catalog.restaurants.filter(r => r.city === city && (!args.open_only || r.is_open) &&
        r.rating >= (args.min_rating ?? 0) && (!args.cuisine || normalize(r.cuisine).includes(normalize(args.cuisine))) &&
        (!args.restaurant || normalize(r.name).includes(normalize(args.restaurant))))
        .map(r => {
          const menu = catalog.dishes.filter(d => d.restaurant_id === r.id && matches(d, r, shopper, args) &&
            (!args.query || normalize(r.name).includes(normalize(args.query)) ||
             normalize(d.name).includes(normalize(args.query))))
            .map(d => dishView(d, r, shopper.profile)).sort((a, b) => b.rating - a.rating || a.price - b.price);
          return { ...r, dishes: menu, eta_minutes: menu.length ? Math.min(...menu.map(d => d.eta_minutes)) : 0 };
        }).filter(r => r.dishes.length).sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
      return { restaurants: found.slice(0, args.limit) };
    },
    get_menu(user, args) {
      const restaurant = catalog.restaurantById.get(args.restaurant_id);
      if (!restaurant) throw new Problem('Restaurant not found.', 404);
      return { restaurant, dishes: catalog.dishes.filter(d => d.restaurant_id === restaurant.id && matches(d, restaurant, user, args))
        .map(d => dishView(d, restaurant, user.profile)) };
    },
    view_cart: async user => cartView(user, await cartRow(user)),
    add_to_cart(user, args) {
      return transaction(async () => {
        if (!catalog.dishById.has(args.dish_id)) throw new Problem('Dish not found.', 404);
        const row = await cartRow(user);
        const old = row.lines.find(line => line.id === args.dish_id)?.quantity ?? 0;
        if (args.mode !== 'set' && args.quantity === 0) throw new Problem('Use set mode to remove a dish.');
        const quantity = args.mode === 'add' && !args.replace_dish_id ? old + args.quantity : args.quantity;
        if (quantity > 50) throw new Problem('Maximum quantity per dish is 50.');
        if (args.replace_dish_id && !row.lines.some(line => line.id === args.replace_dish_id)) throw new Problem('Dish to replace is not in your cart.');
        row.lines = args.mode === 'replace_cart' ? [] : row.lines.filter(line =>
          line.id !== args.dish_id && line.id !== args.replace_dish_id);
        if (quantity) row.lines.push({ id: args.dish_id, quantity });
        row.revision++;
        row.rules = row.lines.length ? mergeRules(row.rules, args, args.mode === 'replace_cart') : {};
        const cart = cartView(user, row);
        validateCart(user, cart, row.rules);
        await saveCart(user, row);
        return cart;
      }, user.id);
    },
    preview_order(user, args) {
      return transaction(async () => {
        const row = await cartRow(user);
        const cart = cartView(user, row);
        if (!cart.items.length) throw new Problem('Your cart is empty.');
        row.rules = mergeRules(row.rules, args);
        validateCart(user, cart, row.rules);
        const confirmation_id = randomUUID();
        const expires_at = now() + confirmationMs;
        await saveCart(user, row);
        await run('INSERT INTO previews (id, user_id, revision, expires, rules) VALUES (?, ?, ?, ?, ?)',
          confirmation_id, user.id, cart.revision, expires_at, JSON.stringify(row.rules));
        return { ...cart, confirmation_id, expires_at, requires_high_total_confirmation: cart.total > 2000 };
      }, user.id);
    },
    async place_order(user, args) {
      const result = await transaction(async () => {
        const preview = await get('SELECT * FROM previews WHERE id = ? AND user_id = ?', args.confirmation_id, user.id);
        const row = await cartRow(user);
        const cart = cartView(user, row);
        if (!preview || now() >= preview.expires || preview.revision !== cart.revision) {
          throw new Problem('A fresh confirmation ID from preview_order is required.', 409);
        }
        validateCart(user, cart, mergeRules(row.rules, JSON.parse(preview.rules)));
        if (cart.total > 2000 && (!args.confirm_high_total || !preview.challenged)) {
          await run('UPDATE previews SET challenged = 1 WHERE id = ?', preview.id);
          return null;
        }
        const orderId = randomUUID();
        await run('INSERT INTO orders (id, user_id, placed, snapshot) VALUES (?, ?, ?, ?)',
          orderId, user.id, now(), JSON.stringify({ ...cart, address: user.profile.address }));
        await saveCart(user, { lines: [], revision: cart.revision + 1 });
        return order(user, orderId);
      }, user.id);
      if (!result) throw new Problem('Total exceeds ₹2,000. Ask the user to confirm again, then set confirm_high_total to true.', 409);
      return result;
    },
    track_order: (user, args) => args.usual && !args.order_id ? usualOrder(user) : order(user, args.order_id),
    cancel_order(user, args) {
      return transaction(async () => {
        const current = await order(user, args.order_id);
        if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(current.status)) throw new Problem('Order is too far along to cancel.', 409);
        await run('UPDATE orders SET cancelled = 1 WHERE id = ? AND user_id = ?', current.order_id, user.id);
        return order(user, current.order_id);
      }, user.id);
    }
  };
  async function call(user, name, input) {
    if (!Object.hasOwn(tools, name)) throw new Problem('Unknown tool.', 404);
    const args = z.object(tools[name].input).parse(input);
    await ready();
    return actions[name](user, args);
  }
  const chatState = {
    async acquire(userId) {
      const lease = randomUUID();
      const row = await get(`INSERT INTO chat_states (user_id, state, lease, lease_until) VALUES (?, '{}', ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until
        WHERE chat_states.lease_until <= ? RETURNING state`, userId, lease, now() + 90000, now());
      return row && { lease, state: JSON.parse(row.state) };
    },
    async release(userId, lease, state) {
      await run('UPDATE chat_states SET state = ?, lease = NULL, lease_until = 0 WHERE user_id = ? AND lease = ?',
        JSON.stringify(state), userId, lease);
    }
  };
  return { signup, login, evalToken, authenticate, call, orderHistory, chatState, loadCatalog, ready, close: db.close };
}
