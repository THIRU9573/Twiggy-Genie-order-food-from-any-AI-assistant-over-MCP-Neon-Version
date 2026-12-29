export const isFinalOrder = order => ['DELIVERED', 'CANCELLED'].includes(order?.status);

export function sidebarOrderStatus(hasDraft, order) {
  if (hasDraft) return { label: 'Cart status', text: 'Not placed yet' };
  if (!order || isFinalOrder(order)) return null;
  return { label: 'Active order status', text: statusText(order.status) };
}

export const statusText = status => status.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
