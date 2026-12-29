import { cities, normalize } from './catalog.js';

const numbers = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ordinals = { first: 1, second: 2, third: 3 };
const quantityPattern = `([1-9][0-9]?|${Object.keys(numbers).join('|')})`;
const money = total => `₹${total.toLocaleString('en-IN')}`;
const yesPattern = /^(?:yes(?: please|,? place (?:it|the order))?|confirm(?: order)?|haan|ha|go ahead)[.! ]*$/i;
const cityPattern = new RegExp(`\\b(?:in|near|around) (${cities.map(normalize).join('|')})\\b`);
const browsePattern = /\b(?:suggest|recommend|recommendations|list|show(?: me)?|what(?:'s| is) good|what can i (?:eat|order))\b/;
const genericChoice = /\b(?:anything|whatever|any (?:food|dish|dishes|meal))\b/;
const orderRequest = /^(?:i (?:want|would like) to )?order\b/;
const priceWords = 'under|below|up to|within|budget(?: of)?|max(?:imum)?|above|over|more than|at least|min(?:imum)(?: of)?';
const priceClause = new RegExp(
  `\\b(${priceWords})\\s*(?:₹|rs\\.?|inr)?\\s*(\\d+(?:,\\d{2,3})*(?:\\.\\d{1,2})?)(?!\\d|[.,]\\d|\\s*(?:min|minutes?)\\b)(?:\\s*(?:rupees?|rs|inr)\\b)?`, 'g'
);
const spendingEnd = new RegExp(`\\b(?:${priceWords}|please|i am|i'm|i want|order|arrives|that)\\b`);
const servingsReply = new RegExp(`^(?:for )?${quantityPattern}(?: (?:servings?|people|persons?|portions?))?[.!?]*$`);

function priceRange(text) {
  let max_total;
  let minimum;
  for (const [, operator, amount] of normalize(text).matchAll(priceClause)) {
    const price = Number(amount.replaceAll(',', ''));
    if (price <= 0 || price >= Number.MAX_SAFE_INTEGER) continue;
    if (/^(above|over|more than|at least|min)/.test(operator)) {
      const strict = /^(above|over|more than)$/.test(operator);
      const floor = strict ? Math.floor(price) + 1 : Math.ceil(price);
      if (!minimum || floor > minimum.floor) minimum = { floor, label: `${strict ? 'over' : 'at least'} ${money(price)}` };
    } else {
      max_total = Math.min(max_total ?? Infinity, Math.floor(price));
    }
  }
  return { max_total, minimum };
}
const numberedChoice = /^(?:please\s+)?(?:(?:order|pick|choose|select|add|go with)\s+)?(?:option\s*)?(?:#\s*)?(\d+|one|two|three|four|five|six|ten)(?:\s+please)?[.!?]*$/;
const ordinalChoice = /^(?:please\s+)?(?:(?:order|pick|choose|select|add|go with)\s+)?(?:the\s+)?(first|second|third)(?:\s+(?:one|option))?(?:\s+please)?[.!?]*$/;
function optionNumber(message) {
  const number = message.match(numberedChoice)?.[1];
  if (number !== undefined) return Object.hasOwn(numbers, number) ? numbers[number] : Number(number);
  return ordinals[message.match(ordinalChoice)?.[1]];
}
const choiceButtons = entries => entries.map(({ d }, index) => ({ number: index + 1, dish: d.name }));
const foodRules = [
  ['peanut', 'peanuts?|groundnuts?'], ['tree_nut', 'tree nuts?|cashews?|almonds?|walnuts?|pistachios?'],
  ['dairy', 'dairy|milk|lactose'], ['egg', 'eggs?'], ['gluten', 'gluten|wheat'],
  ['shellfish', 'shellfish|prawns?|shrimp'], ['soy', 'soy|soya']
];
const exclusion = /\b(?:no|without|allergic to|avoid|allergy to)\s+([^,.!?;]+)|\b([a-z]+(?: nuts)?) free\b|\b(?:have|with) (?:a |an )?([a-z]+(?: nuts)?) allerg(?:y|ies)\b/g;
function exclusions(text) {
  const known = [];
  const unsupported = [];
  for (const match of normalize(text).matchAll(exclusion)) {
    const clause = (match[1] ?? match[2] ?? match[3]).replace(cityPattern, '').split(spendingEnd)[0];
    for (const raw of clause.split(/\s+(?:and|or)\s+|\//)) {
      const item = raw.trim().replace(/^the\s+/, '');
      if (!item || /^(?:spice|dietary restrictions?)$/.test(item)) continue;
      const tag = foodRules.find(([, aliases]) => new RegExp(`^(?:${aliases})$`).test(item))?.[0];
      (tag ? known : unsupported).push(tag ?? item);
    }
  }
  return { allergens: [...new Set(known)], unsupported: [...new Set(unsupported)] };
}

function unrecognizedDish(text) {
  return normalize(text).replace(cityPattern, '').replace(priceClause, '').split(/[,.!?;]|\b(?:no|without|allergic to|avoid|in \d+|that arrives|for|from)\b/)[0]
    .replace(browsePattern, '')
    .replace(/^\s*(?:(?:i (?:want|would like)(?: to)?|order|get me|find me|add|give me|please)(?:\s+|$))+/, '')
    .replace(/\b(?:a|an|me|any|some|something|anything|whatever|food|dish(?:es)?|options?|meal|breakfast|lunch|dinner|snack|top|best|good|nice|light|mild|spicy|veg|vegetarian|jain|eggetarian|nonveg|quick|fast|please)\b/g, '')
    .replace(/^\s*\d+\s*/, '').trim();
}
function parse(text, { dishNames, cuisines, restaurants }) {
  const value = normalize(text.replace(/,/g, ' '));
  const time = value.match(/\b(\d+)\s*(?:min\b|minutes?\b)/);
  const count = value.match(new RegExp(`(?:make (?:it|that) |for (?!the )|^(?:(?:i (?:want|would like) to )?order |get me |add )?)${quantityPattern}\\b(?!\\s*(?:min|minutes|rupees))`));
  const dish = dishNames.find(name => value.includes(name)) ||
    value.match(/\b(chicken biryanis?|biryani|paneer|dosa|noodles|salad)\b/)?.[1]?.replace(/biryanis$/, 'biryani');
  const cuisine = cuisines.find(name => value.includes(normalize(name))) ||
    (/\bdessert|something sweet/.test(value) ? 'Desserts' : undefined);
  const source = normalize(text).replace(priceClause, '').match(/\bfrom (.+?)(?:,| whatever|$)/)?.[1]?.trim();
  const restaurant = restaurants.find(r => value.includes(normalize(r.name)))?.name ?? source;
  const { allergens, unsupported } = exclusions(text);
  const diet = /\bjain\b/.test(value) ? 'jain' : /\b(?:eggetarian)\b/.test(value) ? 'eggetarian'
    : /\b(?:veg|vegetarian)\b/.test(value) && !/\bnon veg/.test(value) ? 'veg' : undefined;
  const max_spice = /\b(?:mild|light|less spicy|not spicy|no spice)\b/.test(value) ? 2 : undefined;
  const min_spice = !max_spice && /\bspicy\b/.test(value) ? 4 : undefined;
  const city = cities.find(name => [value, value.match(cityPattern)?.[1]].includes(normalize(name)));
  return { dish, cuisine: dish && cuisine === 'Biryani' ? undefined : cuisine, restaurant, city, unsupported,
    quantity: count ? (numbers[count[1]] ?? Number(count[1])) : undefined,
    ...priceRange(text),
    max_eta: time ? Number(time[1]) : undefined, diet, allergens, min_spice, max_spice };
}

export function createGenie(chatState, loadCatalog) {
  return async function genie({ user, message, invoke, emit }) {
    const catalog = await loadCatalog();
    const acquired = await chatState.acquire(user.id);
    if (!acquired) return { kind: 'clarification', text: 'Your previous message is still running. Please send this again in a moment.' };
    const current = Date.now() - (acquired.state.updated ?? 0) <= 3600000 ? acquired.state : { rules: {} };
    current.updated = Date.now();
    const call = async (name, args = {}) => {
      emit({ type: 'tool', name, state: 'running' });
      try {
        const result = await invoke(name, args);
        emit({ type: 'tool', name, state: 'done' });
        if (result.items && !result.order_id) emit({ type: 'cart', cart: result });
        return result;
      } catch (error) {
        emit({ type: 'tool', name, state: 'error' });
        throw error;
      }
    };
    const reply = (kind, text, data = {}) => ({ kind, text, ...data });
    async function preview() {
      current.preview = await call('preview_order', current.rules);
      current.high = false;
      const p = current.preview;
      const items = p.items.map(item => `${item.quantity} × ${item.name}`).join(', ');
      return reply('preview', `${items}. Total ${money(p.total)}, estimated delivery in ${p.eta_minutes} minutes. Reply “yes” to confirm.`,
        { preview: p, requiresSecondConfirmation: p.requires_high_total_confirmation });
    }
    try {
      const value = normalize(message);
      if (yesPattern.test(message.trim())) {
        if (!current.preview && current.minimumRequest) {
          return reply('clarification', `How many servings would you like for an order ${current.minimumRequest.minimum.label}?`);
        }
        if (!current.preview) return reply('clarification', 'What would you like to order? I’ll show you the cart before checkout.');
        if (current.preview.requires_high_total_confirmation && !current.high) {
          try {
            await call('place_order', { confirmation_id: current.preview.confirmation_id });
          } catch (error) {
            if (!error.message.includes('exceeds ₹2,000')) throw error;
            current.high = true;
            return reply('high_total', `Your total is ${money(current.preview.total)}. Please reply “yes” again to approve this amount.`);
          }
        }
        const placed = await call('place_order', { confirmation_id: current.preview.confirmation_id, confirm_high_total: current.high });
        current.preview = undefined;
        current.rules = { diet: current.rules.diet, allergens: current.rules.allergens };
        await call('view_cart');
        return reply('ordered', `Order placed. The estimated delivery time is ${placed.eta_minutes} minutes.`, { order: placed });
      }
      current.preview = undefined;
      const options = current.options;
      current.options = undefined;
      const minimumRequest = current.minimumRequest;
      current.minimumRequest = undefined;
      const servings = minimumRequest && value.match(servingsReply)?.[1];
      const selection = servings ? undefined : optionNumber(value);
      if (selection !== undefined) {
        if (!options) return reply('clarification', 'There’s no active list to choose from. Ask me to list the best dishes.');
        const choice = options.entries[selection - 1];
        if (!choice) {
          current.options = options;
          return reply('clarification', `Please pick an option from 1 to ${options.entries.length}.`,
            { choices: choiceButtons(options.entries) });
        }
        current.rules = options.rules;
        await call('add_to_cart', { dish_id: choice.d.id, quantity: options.quantity,
          mode: 'replace_cart', ...current.rules });
        return await preview();
      }
      if (/^(?:no|no thanks|stop|don't order)[.! ]*$/.test(value)) return reply('declined', 'Checkout stopped. Your items are still in your cart.');
      if (/\bcancel (?:my |the )?order\b/.test(value)) {
        const order = await call('cancel_order');
        return reply('cancelled', 'Your order was cancelled.', { order });
      }
      if (/\b(track|where is|status)\b.*\border\b/.test(value)) {
        const order = await call('track_order');
        return reply('tracking', `Your order status is ${order.status.toLowerCase().replaceAll('_', ' ')}.`, { order });
      }
      if (/^(?:view |show )?(?:my |the )?cart$/.test(value)) {
        const cart = await call('view_cart');
        return reply('cart', cart.items.length ? `Your cart total is ${money(cart.total)}.` : 'Your cart is empty.');
      }
      if (/\b(?:my usual|my favou?rite|what do i usually order)\b/.test(value)) {
        let history;
        try {
          history = await call('track_order', { usual: true });
        } catch (error) {
          if (error.message !== 'No available favorites from delivered orders.') throw error;
          return reply('clarification', 'There’s no favorite from a delivered order yet. Which dish or cuisine would you like today?');
        }
        const item = history.usual_item;
        const restaurant = catalog.restaurantById.get(item.restaurant_id);
        return reply('suggestion', `You’ve ordered ${item.name} from ${restaurant.name} before. Say “order ${item.name} from ${restaurant.name}” to check today’s price and delivery time.`);
      }
      if (/^(?:checkout|preview(?: my order)?|place (?:it|the order))$/.test(value)) return await preview();
      const p = servings ? { ...minimumRequest, quantity: numbers[servings] ?? Number(servings) } : parse(message, catalog);
      const edit = /\b(?:make (?:it|that)|swap|replace|remove)\b/.test(value);
      const append = /^add\b/.test(value);
      const city = p.city ?? user.profile.city;
      const otherCity = city !== user.profile.city;
      const browse = servings ? Boolean(minimumRequest.recommendOnly) :
        !edit && !append && !orderRequest.test(value) &&
        (browsePattern.test(value) || genericChoice.test(value) || Boolean(p.city));
      current.rules.allergens = [...new Set([...(current.rules.allergens ?? []), ...p.allergens, ...p.unsupported])];
      if (p.unsupported.length) {
        return reply('unavailable', `I can’t verify ${p.unsupported.join(', ')} against the catalog’s allergen labels. I can’t recommend or add a dish for that request.`);
      }
      const hasDetail = p.dish || p.cuisine || p.restaurant || p.diet || p.allergens.length ||
        p.min_spice || p.max_spice || p.max_total !== undefined || p.minimum || p.max_eta || browse;
      if (otherCity && !browse) {
        return reply('unavailable', `Your delivery city is ${user.profile.city}. You can browse dishes in ${city}, but checkout uses your delivery profile.`);
      }
      if (!servings && !edit && !p.dish && !p.cuisine && value !== normalize(p.city ?? '') &&
        value !== normalize(p.restaurant ?? '')) {
        const requested = unrecognizedDish(message);
        if (requested) return reply('unavailable',
          `I couldn’t find “${requested}” in the ${city} catalog. Ask me to list the best available dishes.`);
      }
      if (!edit && !hasDetail && !current.clarifying) {
        current.clarifying = true;
        return reply('clarification', 'What dish, cuisine, or budget would you like me to search for?');
      }
      if (!edit && !hasDetail) return reply('clarification', 'Which dish or cuisine should I look for?');
      current.clarifying = false;
      const previous = edit || append ? await call('view_cart') : null;
      const targeted = previous?.items.filter(item => value.includes(normalize(item.name.split(' (')[0])) ||
        (value.includes('paneer') && normalize(item.name).includes('paneer')));
      const line = targeted?.length === 1 ? targeted[0] : previous?.items.length === 1 ? previous.items[0] : null;
      if (edit && !line) return reply('clarification', 'Which dish would you like me to change?');
      const editing = edit || append;
      const rules = {
        diet: p.diet ?? current.rules.diet, allergens: current.rules.allergens,
        max_total: p.max_total ?? (editing ? current.rules.max_total : undefined),
        max_eta: p.max_eta ?? (editing ? current.rules.max_eta : undefined)
      };
      if (p.minimum && rules.max_total !== undefined && p.minimum.floor > rules.max_total) {
        return reply('clarification', 'The minimum price is higher than the budget limit. What price range should I use?');
      }
      if (p.minimum && !browse && !editing && !p.quantity && !p.dish && !p.restaurant && !p.cuisine) {
        current.minimumRequest = p;
        return reply('clarification', `I can look for an order ${p.minimum.label}. How many servings would you like?`);
      }
      if (!browse) current.rules = rules;
      if (edit && /\b(make (?:it|that)|remove)\b/.test(value)) {
        const quantity = /\bremove\b/.test(value) ? 0 : p.quantity;
        if (quantity === undefined) return reply('clarification', 'How many servings would you like?');
        if (p.minimum && previous.total + line.price * (quantity - line.quantity) < p.minimum.floor) {
          return reply('unavailable', `That quantity would not give you a cart total ${p.minimum.label}.`);
        }
        const cart = await call('add_to_cart', { dish_id: line.id, mode: 'set',
          quantity, ...rules });
        return cart.items.length ? await preview() : reply('cart', 'Your cart is empty.');
      }
      const quantity = p.quantity ?? line?.quantity ?? 1;
      if (quantity > 50) return reply('clarification', 'How many servings would you like, up to 50 per dish?');
      const baseTotal = (previous?.total ?? 0) - (edit ? line.price * line.quantity : 0);
      const explicitRemaining = rules.max_total === undefined ? undefined : rules.max_total - baseTotal;
      if (explicitRemaining !== undefined && explicitRemaining < quantity) {
        return reply('unavailable', 'There isn’t enough room in that budget. What total would you like to use?');
      }
      const replacement = edit ? value.split(/\b(?:for|with|to)\b/).slice(1).join(' ').trim() : '';
      const replacementDish = edit ? parse(replacement, catalog).dish : undefined;
      if (edit && !replacementDish && replacement && !/^(?:something|anything)\b/.test(replacement)) {
        return reply('unavailable', 'I couldn’t identify that replacement dish in the catalog. What would you like to swap in?');
      }
      if (edit && value.includes('less spicy') && line.spice_level === 1) {
        return reply('unavailable', 'That dish is already at the lowest spice level. Would you like a different mild dish?');
      }
      const query = edit ? replacementDish : p.dish;
      const filters = { query, cuisine: p.cuisine, restaurant: p.restaurant, city, limit: 20,
        ...rules, min_price: p.minimum ? Math.max(0, Math.ceil((p.minimum.floor - baseTotal) / quantity)) : undefined,
        max_price: explicitRemaining === undefined ? undefined : Math.floor(explicitRemaining / quantity),
        min_spice: p.min_spice, max_spice: edit && value.includes('less spicy') ? line.spice_level - 1 : p.max_spice };
      const { restaurants: found } = await call('search_restaurants', filters);
      const candidates = found.flatMap(r => r.dishes.filter(d => d.id !== (edit ? line.id : undefined)).map(d => ({ d, r })));
      const softBudget = user.profile.budget - (previous?.total ?? 0) + (edit ? line.price * line.quantity : 0);
      candidates.sort((a, b) => (!browse || p.max_total !== undefined ?
        Number(b.d.price * quantity <= softBudget) - Number(a.d.price * quantity <= softBudget) : 0) ||
        b.d.rating - a.d.rating || a.d.price - b.d.price || a.d.eta_minutes - b.d.eta_minutes);
      if (!candidates.length) {
        if (p.minimum) {
          if (!editing && !p.quantity && !otherCity) current.minimumRequest = { ...p, recommendOnly: browse };
          const target = browse && quantity === 1 ? 'per dish' : 'for the requested order';
          return reply('unavailable', `I couldn’t find a match ${p.minimum.label} ${target} in ${city}. ` +
            (quantity === 1 && !otherCity ? 'How many servings would you like for a larger order?' : 'Would you like to change the price or quantity?'));
        }
        return reply('unavailable', 'I couldn’t find an available dish that matches those restrictions. Would you like to try a different dish or restaurant?');
      }
      if (browse) {
        const distinctNames = new Set();
        const entries = [];
        for (const candidate of candidates) {
          const name = normalize(candidate.d.name.split(' (')[0]);
          if (distinctNames.has(name)) continue;
          distinctNames.add(name);
          entries.push(candidate);
          if (entries.length === 3) break;
        }
        if (!otherCity) current.options = { entries, rules, quantity };
        const lines = entries.map(({ d, r }, index) =>
          `${index + 1}. ${d.name} from ${r.name} · ${money(d.price * quantity)} · ★ ${d.rating.toFixed(1)}`);
        const next = otherCity ? `Your delivery city is ${user.profile.city}, so these are browse-only options.`
          : 'Choose an option below or reply with its number to preview it in your cart.';
        return reply('recommendations', `Here are some options in ${city}:\n${lines.join('\n')}\n\n${next}`,
          otherCity ? {} : { choices: choiceButtons(entries) });
      }
      const { d, r } = candidates[0];
      await call('add_to_cart', { dish_id: d.id, quantity, mode: editing ? 'add' : 'replace_cart',
        replace_dish_id: edit ? line.id : undefined, ...rules });
      const result = await preview();
      const guidance = d.price * quantity > softBudget && rules.max_total === undefined
        ? ` This is above your default ${money(user.profile.budget)} budget.` : '';
      return { ...result, text: `From ${r.name}. ${result.text}${guidance}` };
    } catch (error) {
      return reply('error', error.message);
    } finally {
      await chatState.release(user.id, acquired.lease, current);
    }
  };
}
