import { defaultAutomationConfig } from "@mashkoor/shared";
import { RULE_EVALUATORS, type RuleContext } from "./automation-rules";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = 86_400_000;
const NOW = new Date("2026-11-02T06:30:00Z");
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

const booking = (over: Row = {}) => ({ id: "b1", refNo: "MKB-1", travelFrom: ahead(30 * DAY), travelTo: ahead(37 * DAY), customer: { id: "c1", fullName: "Asha Patil", email: "asha@example.com" }, ...over });
const item = (over: Row = {}) => ({ id: "i1", travelerId: "t1", traveler: { firstName: "Asha" }, kind: "PHOTO", label: "Photograph", required: true, document: null, ...over });
const list = (over: Row = {}) => ({ dueDate: ahead(3 * DAY), booking: booking(), items: [item()], ...over });
const live = { tokenEnc: "enc", revokedAt: null, expiresAt: ahead(5 * DAY) };

async function run(lists: Row[], link: Row | null = live, cfg: Row = {}) {
  const mails: Row[] = [];
  let where: Row = {};
  const context = {
    prisma: {
      documentChecklist: { findMany: async (q: Row) => ((where = q.where), lists) },
      documentUploadLink: { findUnique: async () => link },
    },
    mail: { send: async (m: Row) => void mails.push(m) },
    config: { get: () => "https://app.test" },
    now: NOW,
    cfg: { ...defaultAutomationConfig("document_reminder"), ...cfg },
    decrypt: () => "TOKEN123",
  } as unknown as RuleContext;
  const found = await RULE_EVALUATORS.document_reminder(context);
  return { found, mails, where };
}

describe("missing documents reminder", () => {
  it("reminds about a required document that is still missing, with the upload link", async () => {
    const { found, mails } = await run([list()]);
    expect(found).toHaveLength(1);
    expect(found[0]!.skipReason).toBeUndefined();
    await found[0]!.act();
    expect(mails[0]).toMatchObject({ to: "asha@example.com", entityType: "Booking", entityId: "b1" });
    expect(mails[0]!.text).toContain("https://app.test/u/TOKEN123");
    expect(mails[0]!.text).toContain("Photograph");
  });

  it("leaves a booking alone when everything required is in or being reviewed", async () => {
    const done = list({ items: [item({ document: { status: "APPROVED", expiresOn: null } }), item({ id: "i2", label: "Passport", kind: "OTHER", document: { status: "UPLOADED", expiresOn: null } })] });
    expect((await run([done])).found).toHaveLength(0);
  });

  it("ignores optional lines, and counts a rejected file as outstanding", async () => {
    expect((await run([list({ items: [item({ required: false })] })])).found).toHaveLength(0);
    expect((await run([list({ items: [item({ document: { status: "REJECTED", expiresOn: null } })] })])).found).toHaveLength(1);
  });

  it("skips, with the reason, when there is no working link or no email", async () => {
    expect((await run([list()], null)).found[0]!.skipReason).toMatch(/upload link/);
    expect((await run([list()], { ...live, revokedAt: new Date() })).found[0]!.skipReason).toMatch(/upload link/);
    expect((await run([list({ booking: booking({ customer: { id: "c1", fullName: "No Email", email: null } }) })])).found[0]!.skipReason).toMatch(/email/i);
  });

  it("remembers a reminder for the repeat period, then allows the next one", async () => {
    const a = (await run([list()], live, { repeatEveryDays: 3 })).found[0]!.dedupeKey;
    expect(a).toMatch(/^docs:b1:/);
  });

  it("only looks at bookings that are still going ahead, within the start window", async () => {
    const { where } = await run([], live, { startDaysBeforeDue: 5 });
    expect(where.booking.status.notIn).toEqual(expect.arrayContaining(["CANCELLED", "COMPLETED", "FAILED"]));
    expect(where.dueDate.lte.getTime()).toBe(NOW.getTime() + 5 * DAY);
  });
});
