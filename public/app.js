import { advancesOrderStatus, followOrderUpdates, isFinalOrder, sidebarOrderStatus, statusText } from './order-status.js';

const $ = selector => document.querySelector(selector);
const ui = {
  dialog: $('#auth'), authForm: $('#auth-form'), message: $('#prompt'), send: $('#send'),
  messages: $('#messages'), welcome: $('#welcome'), account: $('#account')
};
let token = sessionStorage.getItem('twiggyToken');
let profile;
let queued;
let mode;
let activeTrack;
let activeHistory;
let hasDraft = false;
let trackedOrder;
let trackingDisconnected = false;
const orderUpdates = new Map();
const money = value => `₹${value.toLocaleString('en-IN')}`;
const orderDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const labels = {
  search_restaurants: 'Search restaurants', get_menu: 'Read menu', add_to_cart: 'Update cart',
  view_cart: 'Read cart', preview_order: 'Preview order', place_order: 'Check order confirmation',
  track_order: 'Track order', cancel_order: 'Cancel order'
};
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function renderDetails(list, entries) {
  list.replaceChildren(...entries.flatMap(([label, text]) => [element('dt', label), element('dd', text)]));
}
async function api(path, body, init = {}) {
  const response = await fetch(path, {
    ...init, method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    const error = new Error(problem.error ?? 'Request failed.');
    error.status = response.status;
    throw error;
  }
  return response;
}
async function stream(response, onEvent) {
  let pending = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) !== -1) {
      const frame = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      if (frame.startsWith('data: ')) onEvent(JSON.parse(frame.slice(6)));
    }
  }
}
function renderCart(cart) {
  hasDraft = cart.items.length > 0;
  renderSidebarStatus();
  $('#count').textContent = `${cart.items.length} ${cart.items.length === 1 ? 'item' : 'items'}`;
  $('#total').textContent = money(cart.total);
  $('#estimate').textContent = cart.items.length ? `Estimated delivery · ${cart.eta_minutes} min` :
    'Delivery time appears after you add a dish.';
  const container = $('#cart');
  container.replaceChildren();
  if (!cart.items.length) {
    const empty = element('div', undefined, 'empty');
    const icon = element('span', '♧');
    icon.setAttribute('aria-hidden', 'true');
    empty.append(icon, element('strong', 'Your cart is empty'), element('p', 'Meals you add with Genie will appear here.'));
    container.append(empty);
    return;
  }
  for (const item of cart.items) {
    const line = element('div', undefined, 'cart-line');
    const detail = element('div', item.name);
    detail.append(element('small', `Quantity ${item.quantity}`));
    line.append(detail, element('strong', money(item.price * item.quantity)));
    container.append(line);
  }
}
function renderOrder(order) {
  trackedOrder = order;
  trackingDisconnected = false;
  renderSidebarStatus();
}
function recordOrder(order, node) {
  const previous = orderUpdates.get(order.order_id);
  if (!previous) {
    orderUpdates.set(order.order_id, { order, node });
  } else if (order.status !== previous.order.status) {
    if (!advancesOrderStatus(previous.order.status, order.status)) return previous.order;
    previous.order = order;
    previous.node.append(element('div', `Order update · ${statusText(order.status).toLowerCase()}`, 'trace'));
  }
  renderOrder(order);
  return order;
}
function renderSidebarStatus() {
  const box = $('#orders');
  const status = sidebarOrderStatus(hasDraft, trackedOrder);
  box.hidden = !status;
  box.replaceChildren();
  if (!status) return;
  box.append(element('strong', status.label), element('div', status.text));
  if (!hasDraft && trackingDisconnected) {
    box.append(element('div', 'Reconnecting to order updates…'));
  }
}
const history = {
  dialog: $('#history-dialog'), heading: $('#history-heading'),
  status: $('#history-status'), content: $('#history-content')
};
async function requestHistory(path, loading, render) {
  activeHistory?.abort();
  const request = new AbortController();
  activeHistory = request;
  history.status.textContent = loading;
  history.status.hidden = false;
  try {
    const result = await (await api(path, undefined, { signal: request.signal })).json();
    if (request.signal.aborted) return;
    history.status.hidden = true;
    render(result);
  } catch (error) {
    if (request.signal.aborted) return;
    history.status.hidden = false;
    history.status.textContent = error.message;
  }
}
function showOrderDetails(orderId) {
  history.heading.textContent = 'Order details';
  const back = element('button', 'Back to orders', 'outline history-back');
  back.addEventListener('click', () => showOrderHistory());
  history.content.replaceChildren(back);
  void requestHistory(`/api/orders/${encodeURIComponent(orderId)}`, 'Loading order details…', order => {
    const details = element('dl', undefined, 'detail-grid');
    renderDetails(details, [
      ['Order ID', order.order_id], ['Placed', orderDate.format(order.placed_at)],
      ['Status', statusText(order.status)], ['Delivery address', order.address || 'No address on file']
    ]);
    const items = element('ul', undefined, 'order-items');
    for (const item of order.items) {
      const row = element('li', undefined, 'cart-line');
      const name = element('div', item.name);
      name.append(element('small', `Quantity ${item.quantity}`));
      row.append(name, element('strong', money(item.quantity * item.price)));
      items.append(row);
    }
    const total = element('p', undefined, 'order-detail-total');
    total.append(element('span', 'Order total'), element('strong', money(order.total)));
    history.content.append(details, element('h3', 'Items'), items, total);
  });
}
function showOrderHistory(offset = 0) {
  history.heading.textContent = 'Your orders';
  if (!offset) history.content.replaceChildren(element('ul', undefined, 'order-list'));
  const list = history.content.querySelector('.order-list');
  void requestHistory(`/api/orders?offset=${offset}`, 'Loading your orders…', ({ orders, next_offset }) => {
    history.content.querySelector('.history-more')?.remove();
    if (!orders.length && !offset) {
      history.content.append(element('p', 'You haven’t placed any orders yet.', 'history-status'));
      return;
    }
    for (const order of orders) {
      const row = element('li');
      const button = element('button', undefined, 'order-summary');
      const description = element('div');
      description.append(element('strong', order.first_item ?? 'Order'),
        element('small', `${orderDate.format(order.placed_at)} · ${order.item_count} ${order.item_count === 1 ? 'item' : 'items'}`));
      const amount = element('div');
      amount.append(element('strong', money(order.total)), element('small', statusText(order.status)));
      button.append(description, amount);
      button.addEventListener('click', () => showOrderDetails(order.order_id));
      row.append(button);
      list.append(row);
    }
    if (next_offset !== null) {
      const more = element('button', 'Load more orders', 'outline history-more');
      more.addEventListener('click', () => showOrderHistory(next_offset));
      history.content.append(more);
    }
  });
}
async function follow(order, bubble) {
  if (activeTrack?.orderId === order.order_id) return;
  activeTrack?.controller.abort();
  const controller = new AbortController();
  const tracking = { orderId: order.order_id, controller };
  activeTrack = tracking;
  const path = `/api/orders/${order.order_id}`;
  const options = { signal: controller.signal };
  try {
    await followOrderUpdates({
      order, signal: controller.signal,
      subscribe: async onStatus => stream(await api(`${path}/live`, undefined, options), onStatus),
      readStatus: async () => (await api(path, undefined, options)).json(),
      onOrder: current => recordOrder(current, bubble),
      onUnavailable: () => {
        trackingDisconnected = true;
        renderSidebarStatus();
      }
    });
  } finally {
    if (activeTrack === tracking) activeTrack = undefined;
  }
}
function turn(text, type) {
  const node = element('div', undefined, `turn ${type}`);
  const bubble = element('p', text, 'bubble');
  node.append(bubble);
  ui.messages.append(node);
  return { node, bubble };
}
function scroll() {
  if (document.activeElement === ui.message) ui.message.scrollIntoView({ block: 'nearest' });
  else ui.messages.lastElementChild?.scrollIntoView({ block: 'nearest' });
}
async function send(message) {
  if (!message || ui.send.disabled) return;
  if (!token) { queued = message; openAuth(options.demo ? 'demo' : 'login'); return; }
  ui.message.value = '';
  ui.send.disabled = true;
  ui.welcome.hidden = true;
  ui.messages.querySelectorAll('.quick-actions, .quick').forEach(action => action.remove());
  turn(message, 'user');
  const { node, bubble } = turn('Working on it…', 'genie');
  const trace = element('details', undefined, 'trace');
  const list = element('ul');
  trace.append(element('summary', 'Tool activity'), list);
  node.append(trace);
  trace.hidden = true;
  let streamed = '';
  let lastTool;
  try {
    await stream(await api('/api/chat', { message }), event => {
      if (event.type === 'tool') {
        trace.hidden = false;
        if (event.state === 'running') {
          lastTool = element('li', `${labels[event.name] ?? event.name} · running`);
          list.append(lastTool);
        } else if (lastTool) lastTool.textContent = `${labels[event.name] ?? event.name} · ${event.state === 'done' ? 'done' : 'needs attention'}`;
      }
      if (event.type === 'cart') renderCart(event.cart);
      if (event.type === 'delta') { streamed += event.text; bubble.textContent = streamed; }
      if (event.type === 'reply') {
        bubble.textContent = event.text;
        if (event.choices?.length) {
          const actions = element('div', undefined, 'quick-actions');
          for (const choice of event.choices) {
            const button = element('button', `Preview option ${choice.number}`, 'quick');
            button.setAttribute('aria-label', `Preview option ${choice.number}: ${choice.dish}`);
            button.addEventListener('click', () => send(`order option ${choice.number}`));
            actions.append(button);
          }
          node.append(actions);
        }
        if (['preview', 'high_total'].includes(event.kind)) {
          const button = element('button', event.kind === 'high_total' ? 'Yes, approve this total' : 'Yes, confirm', 'quick');
          button.addEventListener('click', () => send('yes'));
          node.append(button);
        }
        if (event.order) {
          const order = recordOrder(event.order, node);
          if (event.kind === 'tracking') bubble.textContent = `Your order status is ${statusText(order.status).toLowerCase()}.`;
          if (activeTrack?.orderId !== order.order_id || isFinalOrder(order)) activeTrack?.controller.abort();
          if (!isFinalOrder(order)) void follow(order, node);
        }
      }
    });
  } catch (error) { bubble.textContent = error.message; }
  finally { ui.send.disabled = false; scroll(); }
}
const options = await (await api('/api/options')).json();
const fields = ui.authForm.elements;
for (const city of options.cities) fields.city.append(element('option', city));
for (const allergen of options.allergens) {
  const label = element('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.name = 'allergen';
  checkbox.value = allergen;
  label.append(checkbox, allergen.replace('_', ' '));
  $('#allergens').append(label);
}
function openAuth(nextMode) {
  mode = nextMode;
  $('#auth-error').textContent = '';
  const signedIn = mode === 'profile';
  $('#auth-heading').textContent = ({ login: 'Sign in', signup: 'Create an account', demo: 'Start a demo', profile: 'Your profile' })[mode];
  ui.authForm.hidden = signedIn;
  $('#credentials').hidden = mode === 'demo';
  $('#profile-fields').hidden = mode === 'login';
  $('#address-field').hidden = mode !== 'signup';
  fields.email.required = fields.password.required = ['login', 'signup'].includes(mode);
  fields.address.required = mode === 'signup';
  $('#auth-submit').textContent = ({ login: 'Sign in', signup: 'Create account', demo: 'Start chat' })[mode] ?? '';
  const actions = $('#auth-actions');
  const detail = $('#account-details');
  actions.replaceChildren();
  detail.hidden = !signedIn;
  if (signedIn) {
    renderDetails(detail, [
      ['Email', profile.email || 'No email on file'],
      ['Delivery address', profile.address || 'No address on file'],
      ['City', profile.city],
      ['Diet', { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'No dietary restriction' }[profile.diet]],
      ['Default budget', money(profile.budget)],
      ['Allergens', profile.allergens.map(a => a.replace('_', ' ')).join(', ') || 'None listed']
    ]);
  }
  const choices = signedIn ? [['Sign out', 'logout']] :
    [['Sign in', 'login'], ['Create account', 'signup'], ...(options.demo ? [['Try demo', 'demo']] : [])];
  for (const [label, value] of choices.filter(([, value]) => value !== mode)) {
    const button = element('button', label, 'outline');
    button.addEventListener('click', () => {
      if (value === 'logout') {
        sessionStorage.removeItem('twiggyToken');
        location.reload();
      } else openAuth(value);
    });
    actions.append(button);
  }
  if (!ui.dialog.open) ui.dialog.showModal();
}
async function restore() {
  profile = await (await api('/api/profile')).json();
  ui.account.textContent = 'Profile';
  $('#order-history').hidden = false;
  $('#location').hidden = false;
  $('#location').textContent = profile.city;
  renderCart(await (await api('/api/cart')).json());
}
ui.authForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = $('#auth-submit');
  submit.disabled = true;
  const data = new FormData(ui.authForm);
  const profile = { city: data.get('city'), diet: data.get('diet'), budget: Number(data.get('budget')),
    address: mode === 'signup' ? data.get('address') : '', allergens: data.getAll('allergen') };
  const input = { email: data.get('email'), password: data.get('password'), profile };
  try {
    const path = mode === 'demo' ? '/api/eval/token' : `/api/${mode}`;
    ({ token } = await (await api(path, mode === 'demo' ? profile : input)).json());
    sessionStorage.setItem('twiggyToken', token);
    await restore();
    ui.dialog.close();
    if (queued) { const prompt = queued; queued = undefined; void send(prompt); }
  } catch (error) { $('#auth-error').textContent = error.message; }
  finally { submit.disabled = false; }
});
ui.account.addEventListener('click', () => openAuth(profile ? 'profile' : 'login'));
$('#close-auth').addEventListener('click', () => ui.dialog.close());
$('#order-history').addEventListener('click', () => {
  if (!history.dialog.open) history.dialog.showModal();
  showOrderHistory();
});
$('#close-history').addEventListener('click', () => history.dialog.close());
history.dialog.addEventListener('close', () => activeHistory?.abort());
$('#composer').addEventListener('submit', event => { event.preventDefault(); void send(ui.message.value.trim()); });
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => send(button.dataset.prompt));
}
if (token) {
  try { await restore(); }
  catch { token = undefined; sessionStorage.removeItem('twiggyToken'); }
}
