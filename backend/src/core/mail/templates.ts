import type { MailMessage } from "./mail.types";

type Built = Pick<MailMessage, "subject" | "text" | "html" | "event">;

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const inr = (amount: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(amount);
const day = (value: string | Date | null | undefined) =>
  value ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(value)) : "—";
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** The shared look for every email: plum header with the wordmark, a body, an optional button, a contact footer. */
export function emailLayout(input: { heading: string; paragraphs: string[]; cta?: { label: string; url: string }; links?: { label: string; url: string }[]; facts?: [string, string][] }): { html: string; text: string } {
  const facts = input.facts?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:16px 0;border:1px solid #eadfe6;border-radius:8px;border-collapse:separate">${input.facts
        .map(([k, v]) => `<tr><td style="padding:9px 14px;color:#6b5a66;font-size:13px;border-bottom:1px solid #f3eaf0">${esc(k)}</td><td style="padding:9px 14px;font-size:14px;font-weight:600;color:#231920;text-align:right;border-bottom:1px solid #f3eaf0">${esc(v)}</td></tr>`)
        .join("")}</table>`
    : "";
  const button = input.cta
    ? `<p style="margin:24px 0"><a href="${esc(input.cta.url)}" style="background:#7a1f5c;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px;display:inline-block">${esc(input.cta.label)}</a></p><p style="font-size:12px;color:#8a7885;word-break:break-all">Or paste this link into your browser:<br>${esc(input.cta.url)}</p>`
    : "";
  const links = input.links?.length
    ? `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#3d3038">${input.links.map((l) => `<a href="${esc(l.url)}" style="color:#7a1f5c;font-weight:600">${esc(l.label)}</a>`).join(" &nbsp;·&nbsp; ")}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f7f3f6;font-family:Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#3a0b2c;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:600">Mashkoor <span style="color:#f3c34a">Tourism</span></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 14px;font-size:20px;color:#231920">${esc(input.heading)}</h1>
${input.paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#3d3038">${esc(p).replace(/\n/g, "<br>")}</p>`).join("")}
${facts}${button}${links}
</td></tr>
<tr><td style="padding:16px 28px;background:#faf7f9;color:#8a7885;font-size:12px;line-height:1.5">Mashkoor International Tourism · G-Sector, N/2 Line, Shop No. 09, Cheeta Camp, Trombay, Mumbai – 400088<br>+91 90827 10830 · info@mashkoor.co.in</td></tr>
</table></td></tr></table></body></html>`;

  const text = [input.heading, "", ...input.paragraphs, ...(input.facts ?? []).map(([k, v]) => `${k}: ${v}`), ...(input.cta ? ["", `${input.cta.label}: ${input.cta.url}`] : []), ...(input.links ?? []).map((l) => `${l.label}: ${l.url}`), "", "— Mashkoor International Tourism"].join("\n");
  return { html, text };
}

function build(event: string, subject: string, layout: Parameters<typeof emailLayout>[0]): Built {
  const { html, text } = emailLayout(layout);
  return { event, subject, html, text };
}

/** How a customer can pay by hand, from the company profile. Shown in invoice emails alongside (or instead of) the online button. */
export interface BankDetails {
  beneficiary: string | null;
  bankName: string | null;
  accountNo: string | null;
  ifsc: string | null;
  upiId: string | null;
}

/** The "how to pay" part of an invoice email: the online option when there is one, and bank / UPI details when the agency has set them. */
function payHow(payUrl: string | null, bank: BankDetails | null): string[] {
  const lines = bank
    ? [
        bank.beneficiary && `Account name: ${bank.beneficiary}`,
        bank.bankName && `Bank: ${bank.bankName}`,
        bank.accountNo && `Account no.: ${bank.accountNo}`,
        bank.ifsc && `IFSC: ${bank.ifsc}`,
        bank.upiId && `UPI: ${bank.upiId}`,
      ].filter((l): l is string => Boolean(l))
    : [];
  const out: string[] = [];
  if (payUrl) out.push("You can pay online with UPI, card or net banking using the button below.");
  if (lines.length) out.push(`${payUrl ? "Or pay" : "You can pay"} by bank transfer or UPI:\n${lines.join("\n")}`);
  if (!payUrl && !lines.length) out.push("Reply to this email or call us to arrange payment.");
  return out;
}

/** One builder per business event. Each returns the subject/body; the caller adds the recipient. */
export const emails = {
  test: () => build("test", "Test email from Mashkoor", { heading: "Email is working", paragraphs: ["This is a test message. If you can read it, outgoing email is set up correctly."] }),

  customerWelcome: (p: { customerName: string; loginUrl: string; email: string }) =>
    build("customer.welcome", "Your trip portal is ready", {
      heading: "Your trips, all in one place",
      paragraphs: [
        `Hello ${firstName(p.customerName)},`,
        "You can now follow your trips online: see your quotations, pay any balance, download your tickets, visa and vouchers, and read updates from our team.",
        `There is no password to remember. Open the portal, enter ${p.email}, and we'll email you a 6-digit code each time you sign in.`,
      ],
      cta: { label: "Open my trips", url: p.loginUrl },
    }),

  tripUpdate: (p: { recipientName: string; bookingRef: string; message: string; url: string }) =>
    build("trip.update", `Update on your trip ${p.bookingRef}`, {
      heading: "An update from our team",
      paragraphs: [`Hello ${firstName(p.recipientName)},`, p.message, `This is about booking ${p.bookingRef}.`],
      cta: { label: "View my trip", url: p.url },
    }),

  documentShared: (p: { recipientName: string; bookingRef: string; documentName: string; url: string }) =>
    build("trip.document", `New document for ${p.bookingRef}: ${p.documentName}`, {
      heading: "A document is ready for you",
      paragraphs: [`Hello ${firstName(p.recipientName)},`, `We've added "${p.documentName}" to booking ${p.bookingRef}. You can download it from your trip page.`],
      cta: { label: "Open my trip", url: p.url },
    }),

  customerCancelRequestToStaff: (p: { customerName: string; bookingRef: string; reason: string; url: string }) =>
    build("customer.cancel_requested", `Cancellation requested: ${p.bookingRef}`, {
      heading: "A customer wants to cancel",
      paragraphs: [`${p.customerName} asked to cancel booking ${p.bookingRef}. Reason: ${p.reason}`, "Nothing has been cancelled or refunded yet — review the booking and get in touch with them."],
      cta: { label: "Review booking", url: p.url },
    }),

  itineraryChangesToStaff: (p: { customerName: string; title: string; message: string; url: string }) =>
    build("itinerary.changes_requested", `Changes requested: ${p.title}`, {
      heading: "A customer wants changes to their plan",
      paragraphs: [`${p.customerName} reviewed "${p.title}" and asked for changes:`, p.message],
      cta: { label: "Open quotation", url: p.url },
    }),

  reviewToStaff: (p: { customerName: string; bookingRef: string; rating: number; comment: string; url: string }) =>
    build("customer.review", `New ${p.rating}-star review from ${p.customerName}`, {
      heading: "A customer reviewed their trip",
      paragraphs: [`${p.customerName} rated booking ${p.bookingRef} ${p.rating} out of 5:`, p.comment, "It's saved as a draft testimonial. Approve it in Testimonials if you'd like it on the website."],
      cta: { label: "Open testimonials", url: p.url },
    }),

  paymentReceipt: (p: { customerName: string; receiptNo: string; amount: number; bookingRef: string; method: string; balanceDue: number }) =>
    build("payment.receipt", `Payment received — ${p.receiptNo}`, {
      heading: "Thank you, we've received your payment",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `We have received ${inr(p.amount)} towards booking ${p.bookingRef}.`, p.balanceDue > 0 ? `The balance still to pay is ${inr(p.balanceDue)}.` : "Your booking is now paid in full. Thank you."],
      facts: [["Receipt no.", p.receiptNo], ["Booking", p.bookingRef], ["Paid via", p.method], ["Amount", inr(p.amount)], ["Balance due", inr(p.balanceDue)]],
    }),

  refundProcessed: (p: { customerName: string; receiptNo: string; amount: number; bookingRef: string }) =>
    build("payment.refund", `Refund processed — ${p.receiptNo}`, {
      heading: "Your refund is on its way",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `We have refunded ${inr(p.amount)} for booking ${p.bookingRef} to the payment method you used. It usually appears in your account within 5–7 working days, depending on your bank.`],
      facts: [["Refund ref.", p.receiptNo], ["Booking", p.bookingRef], ["Amount", inr(p.amount)]],
    }),

  paymentFailedToStaff: (p: { customerName: string; customerPhone: string; bookingRef: string; amount: number; url: string }) =>
    build("payment.failed", `Online payment failed: ${inr(p.amount)} on ${p.bookingRef}`, {
      heading: "A customer's online payment did not go through",
      paragraphs: [`${p.customerName} (${p.customerPhone}) tried to pay ${inr(p.amount)} for booking ${p.bookingRef} and the payment failed.`, "Their payment link still works, so they can try again. It may help to call them."],
      cta: { label: "Open booking", url: p.url },
    }),

  refundFailedToStaff: (p: { customerName: string; bookingRef: string; amount: number; receiptNo: string; reason: string; url: string }) =>
    build("payment.refund_failed", `Refund failed: ${inr(p.amount)} on ${p.bookingRef}`, {
      heading: "A refund did not go through",
      paragraphs: [`The ${inr(p.amount)} refund to ${p.customerName} for booking ${p.bookingRef} (${p.receiptNo}) was not completed. ${p.reason}`, "The customer has not been paid back yet. Please check it in Cashfree and, if needed, pay them another way and record the refund by hand."],
      cta: { label: "Open booking", url: p.url },
    }),

  invoice: (p: { customerName: string; invoiceRef: string; bookingRef: string; total: number; paid: number; balance: number; dueDate: string | null; payUrl: string | null; pdfUrl: string; summary: string[]; notes: string | null; bank: BankDetails | null }) =>
    build("invoice.sent", `Invoice ${p.invoiceRef} — ${inr(p.balance)} due`, {
      heading: `Your invoice ${p.invoiceRef}`,
      paragraphs: [`Hello ${firstName(p.customerName)},`, `Please find your invoice for booking ${p.bookingRef}.`, ...(p.summary.length ? [p.summary.join("\n")] : []), ...(p.notes ? [p.notes] : []), ...payHow(p.payUrl, p.bank)],
      facts: [["Invoice", p.invoiceRef], ["Booking", p.bookingRef], ["Total", inr(p.total)], ["Paid so far", inr(p.paid)], ["Balance due", inr(p.balance)], ...(p.dueDate ? [["Due by", day(p.dueDate)] as [string, string]] : [])],
      ...(p.payUrl ? { cta: { label: `Pay ${inr(p.balance)} now`, url: p.payUrl } } : {}),
      links: [{ label: "Download invoice (PDF)", url: p.pdfUrl }],
    }),

  depositReminder: (p: { customerName: string; title: string; amount: number; payUrl: string; expiresAt: Date; last: boolean }) =>
    build("automation.deposit_reminder", p.last ? `Last reminder: your deposit for ${p.title}` : `A reminder to pay your deposit for ${p.title}`, {
      heading: p.last ? "Your deposit link expires soon" : "A quick reminder about your deposit",
      paragraphs: [`Hi ${firstName(p.customerName)},`, `Your deposit of ${inr(p.amount)} for "${p.title}" hasn't been paid yet. It secures your booking.`, `The link is valid until ${day(p.expiresAt)}. If you have already paid, thank you, and please ignore this message.`],
      cta: { label: `Pay ${inr(p.amount)}`, url: p.payUrl },
    }),

  documentLink: (p: { customerName: string; tripLabel: string; url: string; expiresAt: Date; usesEmailCode: boolean }) =>
    build("documents.link", `Please send your documents for ${p.tripLabel}`, {
      heading: "Your documents, in one place",
      paragraphs: [
        `Hi ${firstName(p.customerName)},`,
        `To prepare your trip (${p.tripLabel}) we need a few documents from each traveller, such as passports and photographs. You can upload them from your phone using the button below.`,
        p.usesEmailCode ? "For your security we will email you a 6-digit code when you open the page." : "Our team will give you a PIN to open the page.",
        `The page is open until ${day(p.expiresAt)}. It only lets you send files; nobody else can see them from it.`,
      ],
      cta: { label: "Upload documents", url: p.url },
    }),

  documentCode: (p: { code: string }) =>
    build("documents.code", `${p.code} is your document upload code`, {
      heading: "Your upload code",
      paragraphs: [`Your code is ${p.code}. It works for 10 minutes. If you did not ask for it, you can ignore this email.`],
    }),

  documentsUploaded: (p: { customerName: string; refNo: string; count: number; url: string }) =>
    build("documents.uploaded", `${p.customerName} sent documents (${p.refNo})`, {
      heading: "New documents to review",
      paragraphs: [`${p.customerName} uploaded ${p.count} file${p.count === 1 ? "" : "s"} for booking ${p.refNo}. They wait for your review.`],
      cta: { label: "Open the booking", url: p.url },
    }),

  documentReminder: (p: { customerName: string; tripLabel: string; missing: string[]; dueDate: Date | null; url: string }) =>
    build("automation.document_reminder", `Documents still needed for ${p.tripLabel}`, {
      heading: "A few documents are still missing",
      paragraphs: [
        `Hi ${firstName(p.customerName)},`,
        `We are still waiting for: ${p.missing.join(", ")}.${p.dueDate ? ` Please send them by ${day(p.dueDate)}.` : ""}`,
        "You can upload them from your phone using the button below. If you have already sent them, thank you, and please ignore this message.",
      ],
      cta: { label: "Upload documents", url: p.url },
    }),

  proposalNudge: (p: { customerName: string; title: string; url: string; validUntil: Date | null; agentName: string | null }) =>
    build("automation.proposal_nudge", `Your proposal: ${p.title}`, {
      heading: "Have you had a chance to look at your proposal?",
      paragraphs: [`Hi ${firstName(p.customerName)},`, `We sent you a plan for "${p.title}"${p.validUntil ? ` that stays open until ${day(p.validUntil)}` : ""}. You can accept it, ask for changes, or tell us it isn't right, all from the page.`, p.agentName ? `${p.agentName} is happy to talk it through.` : "Reply to this email if you would like to talk it through."],
      cta: { label: "Open your proposal", url: p.url },
    }),

  proposalExpiring: (p: { title: string; customerName: string; expiresAt: Date; url: string }) =>
    build("automation.proposal_expiring", `Expires soon: ${p.title}`, {
      heading: "A proposal is about to expire",
      paragraphs: [`${p.customerName} hasn't answered "${p.title}", and the link stops working on ${day(p.expiresAt)}.`, "Extend it, or call them."],
      cta: { label: "Open the quotation", url: p.url },
    }),

  leadUncontacted: (p: { contactName: string; refNo: string; hours: number; url: string; unowned: boolean }) =>
    build("automation.lead_no_contact", `Nobody has contacted ${p.contactName} (${p.refNo})`, {
      heading: "A new lead is waiting",
      paragraphs: [`${p.contactName} came in more than ${p.hours} hour${p.hours === 1 ? "" : "s"} ago and nobody has logged a first contact.`, p.unowned ? "The lead has no owner. Assign it, or take it." : "Please call or message them."],
      cta: { label: "Open the lead", url: p.url },
    }),

  proposalDeposit: (p: { customerName: string; title: string; amount: number; total: number; payUrl: string; expiresAt: Date; bank: BankDetails | null }) =>
    build("itinerary.deposit", `Thank you! Pay your deposit for ${p.title}`, {
      heading: "Thank you for accepting",
      paragraphs: [
        `Hi ${firstName(p.customerName)},`,
        `Your booking for "${p.title}" is created. To secure it, please pay the deposit of ${inr(p.amount)}${p.total > p.amount ? ` (the total is ${inr(p.total)}; we will share the balance schedule separately)` : ""}.`,
        ...payHow(p.payUrl, p.bank),
        `This link is valid until ${day(p.expiresAt)}.`,
      ],
      cta: { label: `Pay ${inr(p.amount)}`, url: p.payUrl },
      facts: [["Deposit", inr(p.amount)], ["Trip total", inr(p.total)]],
    }),

  proposalViewed: (p: { title: string; customerName: string; url: string; again: boolean }) =>
    build("itinerary.viewed", `${p.customerName} ${p.again ? "opened it again" : "opened your quotation"}: ${p.title}`, {
      heading: p.again ? "They came back to your quotation" : "Your quotation was opened",
      paragraphs: [`${p.customerName} ${p.again ? "has opened" : "just opened"} "${p.title}".`, p.again ? "A second look is a good moment to follow up." : "Now is a good time to call or message while it is fresh."],
      cta: { label: "Open the quotation", url: p.url },
    }),

  proposalDeclined: (p: { title: string; customerName: string; url: string; reason: string | null }) =>
    build("itinerary.declined", `${p.customerName} declined: ${p.title}`, {
      heading: "A quotation was declined",
      paragraphs: [`${p.customerName} declined "${p.title}".`, p.reason ? `Reason: ${p.reason}` : "They did not say why.", "The lead is still open. A call may turn it around."],
      cta: { label: "Open the quotation", url: p.url },
    }),

  creditNote: (p: { customerName: string; creditRef: string; invoiceRef: string; total: number; reason: string; newBalance: number; refundDue: number; pdfUrl: string }) =>
    build("invoice.credit_note", `Credit note ${p.creditRef} against invoice ${p.invoiceRef}`, {
      heading: `Credit note ${p.creditRef}`,
      paragraphs: [
        `Hi ${firstName(p.customerName)},`,
        `We have issued a credit note of ${inr(p.total)} against invoice ${p.invoiceRef}.\nReason: ${p.reason}`,
        p.refundDue > 0 ? `You have paid ${inr(p.refundDue)} more than you now owe on this invoice. We will arrange the refund and let you know.` : p.newBalance > 0 ? `The amount still due on the invoice is now ${inr(p.newBalance)}.` : "Nothing further is due on this invoice.",
      ],
      facts: [["Credit note", p.creditRef], ["Against invoice", p.invoiceRef], ["Credited", inr(p.total)], ...(p.refundDue > 0 ? ([["Refund due to you", inr(p.refundDue)]] as [string, string][]) : ([["Balance due", inr(p.newBalance)]] as [string, string][]))],
      links: [{ label: "Download the credit note (PDF)", url: p.pdfUrl }],
    }),

  invoiceReminder: (p: { customerName: string; invoiceRef: string; bookingRef: string; total: number; balance: number; dueDate: string; daysFromDue: number; stage: "UPCOMING" | "DUE_TODAY" | "OVERDUE" | "FINAL"; payUrl: string | null; pdfUrl: string; bank: BankDetails | null }) => {
    const late = p.daysFromDue > 0;
    const when = late ? `was due on ${day(p.dueDate)} (${p.daysFromDue} day${p.daysFromDue === 1 ? "" : "s"} ago)` : p.daysFromDue === 0 ? "is due today" : `is due on ${day(p.dueDate)} (in ${-p.daysFromDue} day${p.daysFromDue === -1 ? "" : "s"})`;
    const lead =
      p.stage === "FINAL"
        ? `This is a final reminder that invoice ${p.invoiceRef} ${when}, with ${inr(p.balance)} still outstanding. Please settle it, or get in touch if there is a problem so we can help.`
        : late
          ? `A reminder that invoice ${p.invoiceRef} ${when}, with ${inr(p.balance)} still outstanding.`
          : `A friendly reminder that invoice ${p.invoiceRef} ${when}. The balance is ${inr(p.balance)}.`;
    return build(
      "invoice.reminder",
      late ? `Overdue: invoice ${p.invoiceRef} — ${inr(p.balance)}` : p.daysFromDue === 0 ? `Due today: invoice ${p.invoiceRef} — ${inr(p.balance)}` : `Reminder: invoice ${p.invoiceRef} — ${inr(p.balance)} due ${day(p.dueDate)}`,
      {
        heading: late ? "Your payment is overdue" : p.daysFromDue === 0 ? "Your payment is due today" : "A reminder about your invoice",
        paragraphs: [`Hello ${firstName(p.customerName)},`, lead, ...payHow(p.payUrl, p.bank), "If you have already paid, thank you — please ignore this email."],
        facts: [["Invoice", p.invoiceRef], ["Booking", p.bookingRef], ["Invoice total", inr(p.total)], ["Balance due", inr(p.balance)], ["Due date", day(p.dueDate)]],
        ...(p.payUrl ? { cta: { label: `Pay ${inr(p.balance)} now`, url: p.payUrl } } : {}),
        links: [{ label: "Download invoice (PDF)", url: p.pdfUrl }],
      },
    );
  },

  paymentLink: (p: { customerName: string; amount: number; bookingRef: string; url: string; expiresAt: Date | string }) =>    build("payment.link", `Payment request — ${inr(p.amount)} for ${p.bookingRef}`, {
      heading: "Your secure payment link",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `Please use the button below to pay ${inr(p.amount)} for booking ${p.bookingRef}. The link is valid until ${day(p.expiresAt)}.`],
      cta: { label: `Pay ${inr(p.amount)}`, url: p.url },
    }),

  bookingConfirmed: (p: { customerName: string; bookingRef: string; destination: string | null; travelFrom: string | null; totalSell: number; balanceDue: number }) =>
    build("booking.confirmed", `Booking confirmed — ${p.bookingRef}`, {
      heading: "Your booking is confirmed",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `Good news: booking ${p.bookingRef}${p.destination ? ` for ${p.destination}` : ""} is confirmed. Our team will share your travel documents as they are ready.`],
      facts: [["Booking", p.bookingRef], ["Departure", day(p.travelFrom)], ["Total", inr(p.totalSell)], ["Balance due", inr(p.balanceDue)]],
    }),

  bookingCancelled: (p: { customerName: string; bookingRef: string; reason: string | null }) =>
    build("booking.cancelled", `Booking cancelled — ${p.bookingRef}`, {
      heading: "Your booking has been cancelled",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `Booking ${p.bookingRef} has been cancelled.${p.reason ? ` Reason: ${p.reason}.` : ""} If you have questions about refunds, please contact us.`],
    }),

  itineraryShared: (p: { customerName: string; title: string; url: string; validUntil: Date | string | null; agentName: string | null }) =>
    build("itinerary.shared", `Your trip plan: ${p.title}`, {
      heading: "Your quotation is ready",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `${p.agentName ?? "Our team"} has prepared "${p.title}" for you. Open it to see the day-by-day plan and pricing, and accept it when you're happy.${p.validUntil ? ` This proposal is valid until ${day(p.validUntil)}.` : ""}`],
      cta: { label: "View quotation", url: p.url },
    }),

  partnerApproved: (p: { contactName: string; companyName: string; loginUrl: string }) =>
    build("partner.approved", "Your partner account is approved", {
      heading: "Welcome aboard",
      paragraphs: [`Hello ${firstName(p.contactName)},`, `${p.companyName} has been approved as a partner. Our team will send your sign-in invitation shortly.`],
      cta: { label: "Partner portal", url: p.loginUrl },
    }),

  walletTopUp: (p: { contactName: string; amount: number; balance: number; note: string | null }) =>
    build("wallet.topup", `Wallet credited — ${inr(p.amount)}`, {
      heading: "Your wallet has been topped up",
      paragraphs: [`Hello ${firstName(p.contactName)},`, `${inr(p.amount)} has been added to your wallet.${p.note ? ` (${p.note})` : ""}`],
      facts: [["Credited", inr(p.amount)], ["New balance", inr(p.balance)]],
    }),

  walletLow: (p: { contactName: string; companyName: string; available: number }) =>
    build("wallet.low", "Your wallet balance is running low", {
      heading: "Low wallet balance",
      paragraphs: [`Hello ${firstName(p.contactName)},`, `${p.companyName} has ${inr(p.available)} available to spend (balance plus credit). Please top up to keep bookings flowing.`],
    }),

  balanceReminder: (p: { customerName: string; bookingRef: string; travelFrom: string | null; balanceDue: number; daysToGo: number; payUrl: string | null }) =>
    build("booking.balance_reminder", `Balance due for ${p.bookingRef} — travel in ${p.daysToGo} days`, {
      heading: "A gentle reminder about your balance",
      paragraphs: [`Hello ${firstName(p.customerName)},`, `Your trip departs in ${p.daysToGo} days (${day(p.travelFrom)}). ${inr(p.balanceDue)} is still due on booking ${p.bookingRef}. Please clear it so we can issue your documents on time.`],
      ...(p.payUrl ? { cta: { label: `Pay ${inr(p.balanceDue)}`, url: p.payUrl } } : {}),
    }),

  bookingSubmittedToStaff: (p: { partnerName: string; bookingRef: string; total: number; url: string }) =>
    build("b2b.booking_submitted", `Approval needed: ${p.bookingRef} from ${p.partnerName}`, {
      heading: "A partner booking is waiting for approval",
      paragraphs: [`${p.partnerName} submitted booking ${p.bookingRef} worth ${inr(p.total)}. Review and confirm it to debit their wallet.`],
      cta: { label: "Open booking", url: p.url },
    }),

  /** A visitor booked a fixed departure directly on the website and is on their way to pay (or has just paid). */
  websiteBookingToStaff: (p: { customerName: string; bookingRef: string; packageTitle: string; departureDate: string | null; travelerCount: number; amountDue: number; url: string }) =>
    build("website.booking_created", `New website booking: ${p.bookingRef} — ${p.customerName}`, {
      heading: "A customer booked directly on the website",
      paragraphs: [`${p.customerName} booked ${p.travelerCount} traveller(s) on "${p.packageTitle}"${p.departureDate ? ` departing ${day(p.departureDate)}` : ""}. The seat is held pending ${inr(p.amountDue)} payment.`],
      cta: { label: "Open booking", url: p.url },
    }),

  cancelRequestToStaff: (p: { partnerName: string; bookingRef: string; reason: string; url: string }) =>
    build("b2b.cancel_requested", `Cancellation requested: ${p.bookingRef}`, {
      heading: "A partner wants to cancel a booking",
      paragraphs: [`${p.partnerName} asked to cancel ${p.bookingRef}. Reason: ${p.reason}`],
      cta: { label: "Review booking", url: p.url },
    }),

  itineraryAcceptedToStaff: (p: { title: string; customerName: string | null; url: string }) =>
    build("itinerary.accepted", `Quotation accepted: ${p.title}`, {
      heading: "A customer accepted a quotation",
      paragraphs: [`${p.customerName ?? "The customer"} accepted "${p.title}". You can now convert it into a booking.`],
      cta: { label: "Open quotation", url: p.url },
    }),

  onlinePaymentToStaff: (p: { customerName: string; bookingRef: string; amount: number; receiptNo: string; url: string }) =>
    build("payment.online_received", `Online payment: ${inr(p.amount)} on ${p.bookingRef}`, {
      heading: "An online payment came in",
      paragraphs: [`${p.customerName} paid ${inr(p.amount)} on booking ${p.bookingRef} (receipt ${p.receiptNo}).`],
      cta: { label: "Open booking", url: p.url },
    }),

  staffDigest: (p: { name: string; items: { label: string; count: number }[]; url: string }) =>
    build("digest.daily", `Your day: ${p.items.reduce((s, i) => s + i.count, 0)} things need attention`, {
      heading: `Good morning, ${firstName(p.name)}`,
      paragraphs: ["Here is what needs your attention today."],
      facts: p.items.map((i): [string, string] => [i.label, String(i.count)]),
      cta: { label: "Open dashboard", url: p.url },
    }),

  booksDisagree: (p: { name: string; items: { label: string; count: number }[]; url: string }) =>
    build("finance.books_disagree", "Money records need checking", {
      heading: `Hello ${firstName(p.name)}`,
      paragraphs: ["This morning's check found money records that don't agree. The number beside each line is how many records are affected.", "Open Accounts and choose Check the books to see which ones."],
      facts: p.items.map((i): [string, string] => [`Not right: ${i.label}`, String(i.count)]),
      cta: { label: "Open Accounts", url: p.url },
    }),
};
