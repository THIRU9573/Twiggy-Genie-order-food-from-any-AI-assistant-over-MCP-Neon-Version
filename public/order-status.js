export const isFinalOrder = order => ['DELIVERED', 'CANCELLED'].includes(order?.status);
const orderStages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function advancesOrderStatus(previous, current) {
  if (isFinalOrder({ status: previous })) return false;
  return current === 'CANCELLED' || orderStages.indexOf(current) > orderStages.indexOf(previous);
}

export function sidebarOrderStatus(hasDraft, order) {
  if (hasDraft) return { label: 'Cart status', text: 'Not placed yet' };
  if (!order || isFinalOrder(order)) return null;
  return { label: 'Active order status', text: statusText(order.status) };
}

export const statusText = status => status.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());

export async function followOrderUpdates({ order, subscribe, readStatus, onOrder, onUnavailable, signal,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  function receive(next) {
    if (signal.aborted || next.order_id !== order.order_id) return;
    if (next.status !== order.status && !advancesOrderStatus(order.status, next.status)) return;
    order = next;
    onOrder(next);
  }

  try { await subscribe(receive); }
  catch (error) {
    if (signal.aborted || [401, 403, 404].includes(error.status)) return;
    onUnavailable();
  }
  // The stream can end before the order does. Reconcile with the order endpoint immediately.
  let delay = 4000;
  while (!signal.aborted && !isFinalOrder(order)) {
    try {
      receive(await readStatus());
      delay = 4000;
    } catch (error) {
      if (signal.aborted || [401, 403, 404].includes(error.status)) return;
      onUnavailable();
      delay = Math.min(delay * 2, 15000);
    }
    if (!signal.aborted && !isFinalOrder(order)) await wait(delay);
  }
}
