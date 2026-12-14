import { sequence, step } from "better-nudge";

declare const billing: {
  unpaidBetween(from: Date, to: Date): Promise<Array<{ userId: string; dueAt: Date; number: string }>>;
  isPaid(invoice: string): Promise<boolean>;
};

export const unpaid = sequence("unpaid_invoice", {
  candidates: async ({ window }) => {
    const rows = await billing.unpaidBetween(window.from, window.to);
    return rows.map((r) => ({ userId: r.userId, anchor: r.dueAt, data: { invoice: r.number } }));
  },
  steps: [
    step("3d", {
      id: "reminder",
      category: "transactional",
      template: () => ({ subject: "Your invoice is due", html: "<p>...</p>" }),
    }),
  ],
  stillEligible: async ({ data }) => !(await billing.isPaid(data?.invoice as string)),
});

// One person may owe two invoices at once: `ref` names the object, so each invoice gets its own reminder.
// Without it, a reminder sent after an anchor counts for every row of that person.
export const perInvoice = sequence("invoice_due", {
  candidates: async ({ window }) => {
    const rows = await billing.unpaidBetween(window.from, window.to);
    return rows.map((r) => ({ userId: r.userId, ref: r.number, anchor: r.dueAt, data: { invoice: r.number } }));
  },
  steps: [
    step("3d", {
      id: "reminder",
      category: "transactional",
      template: ({ data }) => ({ subject: `Invoice ${String(data.invoice)} is due`, html: "<p>...</p>" }),
    }),
  ],
  stillEligible: async ({ data }) => !(await billing.isPaid(data?.invoice as string)),
});
