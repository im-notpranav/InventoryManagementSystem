// Late work orders (v4). Run daily by the scheduler.
//   * 3 days and 1 day before the delivery deadline: remind the vendor if qty is still unsent.
//   * After the deadline: tell the HOD(s) once that the order is overdue.
// WorkOrder.last_reminder / overdue_notified_at make every message go out only once;
// extending the deadline clears both so the cycle starts again.
const prisma = require('../config/db');
const { FRONTEND_URL, WO_LEDGER_INCLUDE, quantityLedger, hodsFor, notify, requestDept } = require('./orderCycle');

const OPEN = ['issued', 'in_delivery'];
const DAY = 864e5;

const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
// Whole days from today to the deadline day (0 = due today, negative = overdue).
const daysUntil = (deadline, now = new Date()) => Math.round((startOfDay(deadline) - startOfDay(now)) / DAY);

const isOverdue = (wo, now = new Date()) => OPEN.includes(wo.status) && daysUntil(wo.delivery_deadline, now) < 0;

const pendingText = (ledger) => ledger
  .filter((l) => l.remaining > 0)
  .map((l) => `${l.product?.name || 'Item'} × ${l.remaining}`)
  .join(', ');

async function runLateOrders(now = new Date()) {
  const wos = await prisma.workOrder.findMany({
    where: { status: { in: OPEN } },
    include: { ...WO_LEDGER_INCLUDE, vendor: true },
  });
  let reminders = 0;
  let overdue = 0;

  for (const wo of wos) {
    const ledger = quantityLedger(wo);
    const unsent = ledger.some((l) => l.remaining > 0);
    const outstanding = ledger.some((l) => l.remaining > 0 || l.in_flight > 0);
    const days = daysUntil(wo.delivery_deadline, now);

    // Vendor reminders: stage 3 (2–3 days left), stage 1 (due tomorrow or today).
    const stage = days >= 0 && days <= 1 ? 1 : days >= 2 && days <= 3 ? 3 : null;
    if (unsent && stage && (wo.last_reminder == null || wo.last_reminder > stage)) {
      const claimed = await prisma.workOrder.updateMany({
        where: { wo_id: wo.wo_id, OR: [{ last_reminder: null }, { last_reminder: { gt: stage } }] },
        data: { last_reminder: stage },
      });
      if (claimed.count) {
        reminders += 1;
        const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
        notify([{ user_id: wo.vendor.user_id || undefined, email: wo.vendor.email }], {
          type: 'wo_deadline',
          message: `${wo.wo_number} is due ${when}: ${pendingText(ledger)}`,
          link: '/vendor-portal',
          email: {
            subject: `Delivery due ${when}: ${wo.wo_number}`,
            heading: `Your delivery is due ${when}`,
            intro: 'These items are still to be sent. Upload the invoice and dispatch details in the vendor portal.',
            rows: [
              ['Work order', wo.wo_number],
              ['Deliver by', new Date(wo.delivery_deadline).toDateString()],
              ['Still to send', pendingText(ledger)],
            ],
            cta: { label: 'Open vendor portal', url: `${FRONTEND_URL()}/vendor-portal` },
          },
        });
      }
    }

    // Overdue: tell the HOD once.
    if (outstanding && days < 0 && !wo.overdue_notified_at) {
      const claimed = await prisma.workOrder.updateMany({
        where: { wo_id: wo.wo_id, overdue_notified_at: null },
        data: { overdue_notified_at: now },
      });
      if (claimed.count) {
        overdue += 1;
        notify(await hodsFor(requestDept(wo.request)), {
          type: 'wo_overdue',
          message: `${wo.wo_number} (${wo.vendor.vendor_name}) is ${-days} day(s) late`,
          link: '/work-orders',
          email: {
            subject: `Overdue: ${wo.wo_number}`,
            heading: 'A work order is overdue',
            intro: 'You can extend the deadline or cancel the remaining quantity from the work order.',
            rows: [
              ['Work order', wo.wo_number],
              ['Vendor', wo.vendor.vendor_name],
              ['Was due', new Date(wo.delivery_deadline).toDateString()],
              ['Still open', pendingText(ledger) || 'Goods in transit or under review'],
            ],
            cta: { label: 'Open work orders', url: `${FRONTEND_URL()}/work-orders` },
          },
        });
      }
    }
  }
  return { reminders, overdue };
}

module.exports = { runLateOrders, isOverdue, daysUntil };
