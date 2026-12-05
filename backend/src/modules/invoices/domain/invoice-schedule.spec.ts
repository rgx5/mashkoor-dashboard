import {
  currentReminderStep,
  DEFAULT_REMINDER_OFFSETS,
  daysBetween,
  daysOverdue,
  addDaysYmd,
  invoiceReminderSettingsSchema,
  istYmd,
  nextReminderStep,
  reminderSteps,
} from "@mashkoor/shared";
import { InvoiceLinkService } from "./invoice-links.service";
import { emails } from "../../../core/mail/templates";

describe("dates in India time", () => {
  it("counts whole calendar days, across month and year ends and leap days", () => {
    expect(daysBetween("2026-11-10", "2026-11-13")).toBe(3);
    expect(daysBetween("2026-11-13", "2026-11-10")).toBe(-3);
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2); // 2028 is a leap year
    expect(addDaysYmd("2026-11-28", 5)).toBe("2026-12-03");
    expect(addDaysYmd("2026-01-03", -5)).toBe("2025-12-29");
  });

  it("turns a moment into the Indian calendar day, even just either side of midnight", () => {
    expect(istYmd(new Date("2026-11-10T18:29:59Z"))).toBe("2026-11-10"); // 23:59:59 IST
    expect(istYmd(new Date("2026-11-10T18:30:00Z"))).toBe("2026-11-11"); // 00:00:00 IST the next day
  });

  it("says how late an invoice is: zero until the day after its due date", () => {
    expect(daysOverdue("2026-11-10", "2026-11-09")).toBe(0);
    expect(daysOverdue("2026-11-10", "2026-11-10")).toBe(0);
    expect(daysOverdue("2026-11-10", "2026-11-11")).toBe(1);
    expect(daysOverdue("2026-11-10", "2026-12-10")).toBe(30);
    expect(daysOverdue(null, "2026-12-10")).toBe(0);
  });
});

describe("the reminder schedule", () => {
  const due = "2026-11-10";
  const offsets = [...DEFAULT_REMINDER_OFFSETS]; // -3, 0, 3, 7, 14

  it("lays out the steps around the due date, with the last one after it as the final reminder", () => {
    expect(reminderSteps(due, "2026-11-01", offsets).map((s) => [s.date, s.stage])).toEqual([
      ["2026-11-07", "UPCOMING"],
      ["2026-11-10", "DUE_TODAY"],
      ["2026-11-13", "OVERDUE"],
      ["2026-11-17", "OVERDUE"],
      ["2026-11-24", "FINAL"],
    ]);
  });

  it("does not call a lone reminder after the due date 'final'", () => {
    expect(reminderSteps(due, "2026-11-01", [0, 5]).map((s) => s.stage)).toEqual(["DUE_TODAY", "OVERDUE"]);
    expect(reminderSteps(due, "2026-11-01", [0, 5, 12]).map((s) => s.stage)).toEqual(["DUE_TODAY", "OVERDUE", "FINAL"]);
    expect(reminderSteps(due, "2026-11-01", [-2, 5]).map((s) => s.stage)).toEqual(["UPCOMING", "OVERDUE"]);
  });

  it("ignores steps on or before the day the invoice was sent", () => {
    expect(reminderSteps(due, "2026-11-09", offsets).map((s) => s.offset)).toEqual([0, 3, 7, 14]); // "3 days before" was already past when it went out
    expect(reminderSteps(due, "2026-11-10", offsets).map((s) => s.offset)).toEqual([3, 7, 14]); // sent on the due date: no reminder the same day
    expect(reminderSteps(due, "2026-12-30", offsets)).toEqual([]);
  });

  it("copes with unsorted and repeated offsets", () => {
    expect(reminderSteps(due, "2026-11-01", [7, 0, 7, -3]).map((s) => s.offset)).toEqual([-3, 0, 7]);
  });

  it("makes only the latest arrived step current, so missed ones are not sent late all at once", () => {
    const steps = reminderSteps(due, "2026-11-01", offsets);
    expect(currentReminderStep(steps, "2026-11-06")).toBeNull();
    expect(currentReminderStep(steps, "2026-11-07")?.offset).toBe(-3);
    expect(currentReminderStep(steps, "2026-11-09")?.offset).toBe(-3);
    expect(currentReminderStep(steps, "2026-11-10")?.offset).toBe(0);
    expect(currentReminderStep(steps, "2026-11-20")?.offset).toBe(7); // the 3-day step was skipped over
    expect(currentReminderStep(steps, "2027-03-01")?.offset).toBe(14);
  });

  it("knows which step comes next", () => {
    const steps = reminderSteps(due, "2026-11-01", offsets);
    expect(nextReminderStep(steps, "2026-11-01")?.date).toBe("2026-11-07");
    expect(nextReminderStep(steps, "2026-11-07")?.date).toBe("2026-11-10");
    expect(nextReminderStep(steps, "2026-11-24")).toBeNull();
  });
});

describe("reminder settings", () => {
  it("default to on, with the standard schedule", () => {
    expect(invoiceReminderSettingsSchema.parse({})).toEqual({ enabled: true, offsets: [-3, 0, 3, 7, 14] });
  });

  it("keep sensible limits", () => {
    expect(invoiceReminderSettingsSchema.safeParse({ offsets: [] }).success).toBe(false);
    expect(invoiceReminderSettingsSchema.safeParse({ offsets: [-31] }).success).toBe(false);
    expect(invoiceReminderSettingsSchema.safeParse({ offsets: [91] }).success).toBe(false);
    expect(invoiceReminderSettingsSchema.safeParse({ offsets: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).success).toBe(false);
    expect(invoiceReminderSettingsSchema.safeParse({ offsets: [1.5] }).success).toBe(false);
    expect(invoiceReminderSettingsSchema.safeParse({ enabled: false, offsets: [0] }).success).toBe(true);
  });
});

describe("signed invoice PDF links", () => {
  const signer = new InvoiceLinkService({ get: (key: string) => (key === "TOKEN_PEPPER" ? "pepper-for-tests-only" : "https://app.agency.test/") } as never);
  const id = "11111111-1111-4111-8111-111111111111";
  const parts = (url: string) => {
    const u = new URL(url);
    return { path: u.pathname, e: Number(u.searchParams.get("e")), s: u.searchParams.get("s")! };
  };

  it("builds a link that verifies", () => {
    const { path, e, s } = parts(signer.pdfUrl(id));
    expect(path).toBe(`/api/v1/public/invoices/${id}/pdf`);
    expect(signer.verify(id, e, s)).toBe(true);
  });

  it("rejects a different invoice, a tampered expiry or signature, and a missing one", () => {
    const { e, s } = parts(signer.pdfUrl(id));
    expect(signer.verify("22222222-2222-4222-8222-222222222222", e, s)).toBe(false);
    expect(signer.verify(id, e + 86_400, s)).toBe(false); // extending the expiry invalidates the signature
    expect(signer.verify(id, e, s.slice(0, -2) + "xx")).toBe(false);
    expect(signer.verify(id, e, "")).toBe(false);
    expect(signer.verify(id, Number.NaN, s)).toBe(false);
  });

  it("expires on its own", () => {
    const issued = Date.UTC(2026, 10, 1);
    const { e, s } = parts(signer.pdfUrl(id, 90, issued));
    expect(signer.verify(id, e, s, issued + 89 * 86_400_000)).toBe(true);
    expect(signer.verify(id, e, s, issued + 91 * 86_400_000)).toBe(false);
  });

  it("is made with a secret, so another server's links don't work", () => {
    const other = new InvoiceLinkService({ get: (key: string) => (key === "TOKEN_PEPPER" ? "a-different-pepper" : "https://x.test") } as never);
    const { e, s } = parts(other.pdfUrl(id));
    expect(signer.verify(id, e, s)).toBe(false);
  });
});

describe("invoice emails", () => {
  const bank = { beneficiary: "Wanderly Holidays", bankName: "HDFC Bank", accountNo: "5020001234567", ifsc: "HDFC0001234", upiId: "wanderly@hdfcbank" };
  const base = { customerName: "Asha Patil", invoiceRef: "TVV-26-000007", bookingRef: "TVB-26-000012", pdfUrl: "https://app.test/pdf?x=1" };

  it("the invoice email leads with a pay button when online payment is available, and always offers the PDF", () => {
    const mail = emails.invoice({ ...base, total: 50_000, paid: 10_000, balance: 40_000, dueDate: "2026-11-10", payUrl: "https://app.test/pay/abc", summary: ["• Flights — 2 × Rs. 20,000"], notes: null, bank: null });
    expect(mail.subject).toBe("Invoice TVV-26-000007 — Rs. 40,000 due".replace("Rs. ", "₹"));
    expect(mail.html).toContain("https://app.test/pay/abc");
    expect(mail.html).toContain("Pay ₹40,000 now");
    expect(mail.html).toContain("Download invoice (PDF)");
    expect(mail.html).toContain("https://app.test/pdf?x=1");
    expect(mail.text).toContain("Balance due: ₹40,000");
    expect(mail.text).toContain("Download invoice (PDF): https://app.test/pdf?x=1");
  });

  it("shows bank and UPI details alongside, or instead of, the button", () => {
    const withBoth = emails.invoice({ ...base, total: 5_000, paid: 0, balance: 5_000, dueDate: null, payUrl: "https://app.test/pay/abc", summary: [], notes: null, bank });
    expect(withBoth.text).toMatch(/Or pay by bank transfer or UPI/);
    const instead = emails.invoice({ ...base, total: 5_000, paid: 0, balance: 5_000, dueDate: null, payUrl: null, summary: [], notes: null, bank });
    expect(instead.html).not.toContain("Pay ₹5,000 now");
    expect(instead.text).toContain("Account no.: 5020001234567");
    expect(instead.text).toContain("IFSC: HDFC0001234");
    expect(instead.text).toContain("UPI: wanderly@hdfcbank");
  });

  it("falls back to asking the customer to get in touch when there is no way to pay online or by bank", () => {
    const mail = emails.invoice({ ...base, total: 5_000, paid: 0, balance: 5_000, dueDate: null, payUrl: null, summary: [], notes: null, bank: null });
    expect(mail.text).toContain("Reply to this email or call us to arrange payment.");
  });

  it("reminders change tone with how late the invoice is", () => {
    const reminder = (daysFromDue: number, stage: "UPCOMING" | "DUE_TODAY" | "OVERDUE" | "FINAL") => emails.invoiceReminder({ ...base, total: 50_000, balance: 40_000, dueDate: "2026-11-10", daysFromDue, stage, payUrl: "https://app.test/pay/abc", bank: null });
    expect(reminder(-3, "UPCOMING").subject).toBe("Reminder: invoice TVV-26-000007 — ₹40,000 due 10 Nov 2026");
    expect(reminder(-3, "UPCOMING").text).toContain("is due on 10 Nov 2026 (in 3 days)");
    expect(reminder(-1, "UPCOMING").text).toContain("(in 1 day)");
    expect(reminder(0, "DUE_TODAY").subject).toBe("Due today: invoice TVV-26-000007 — ₹40,000");
    expect(reminder(0, "DUE_TODAY").text).toContain("is due today");
    expect(reminder(3, "OVERDUE").subject).toBe("Overdue: invoice TVV-26-000007 — ₹40,000");
    expect(reminder(3, "OVERDUE").text).toContain("was due on 10 Nov 2026 (3 days ago)");
    expect(reminder(1, "OVERDUE").text).toContain("(1 day ago)");
    expect(reminder(14, "FINAL").text).toMatch(/final reminder/i);
    for (const stage of [["UPCOMING", -3], ["DUE_TODAY", 0], ["OVERDUE", 5], ["FINAL", 14]] as const) {
      const mail = reminder(stage[1], stage[0]);
      expect(mail.html).toContain("Pay ₹40,000 now");
      expect(mail.text).toContain("If you have already paid, thank you");
    }
  });
});
