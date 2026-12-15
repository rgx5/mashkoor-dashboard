import { formatFyNumber, SequenceService } from "./sequence.service";

/** A fake transaction whose counter answers like the NumberSequence upsert, one counter per (key, year). */
const fakeTx = () => {
  const counters = new Map<string, number>();
  const calls: { key: string; year: number }[] = [];
  const tx = {
    $queryRaw: jest.fn(async (_strings: TemplateStringsArray, key: string, year: number) => {
      calls.push({ key, year });
      const id = `${key}:${year}`;
      counters.set(id, (counters.get(id) ?? 0) + 1);
      return [{ current: counters.get(id) }];
    }),
  };
  return { tx: tx as never, calls };
};

const service = () => new SequenceService({} as never);

describe("financial-year invoice numbers", () => {
  it("fits GST's 16 characters whatever the prefix length", () => {
    expect(formatFyNumber("MKV", "26-27", 1)).toBe("MKV/26-27/000001");
    expect(formatFyNumber("ABCV", "26-27", 1)).toBe("ABCV/26-27/00001");
    expect(formatFyNumber("MKV", "26-27", 1)).toHaveLength(16);
    expect(formatFyNumber("ABCV", "26-27", 99_999)).toHaveLength(16);
  });

  it("counts on in the same financial year", async () => {
    const { tx } = fakeTx();
    const seq = service();
    expect(await seq.next("invoice", tx, new Date("2026-06-10T05:00:00Z"))).toBe("MKV/26-27/000001");
    expect(await seq.next("invoice", tx, new Date("2027-02-01T05:00:00Z"))).toBe("MKV/26-27/000002");
  });

  it("starts again on 1 April, India time", async () => {
    const { tx, calls } = fakeTx();
    const seq = service();
    // 31 March 2026, 23:00 IST is still FY 25-26; 1 April 00:30 IST (a few hours before 1 April in UTC) is the new year.
    expect(await seq.next("invoice", tx, new Date("2026-03-31T17:30:00Z"))).toBe("MKV/25-26/000001");
    expect(await seq.next("invoice", tx, new Date("2026-03-31T19:00:00Z"))).toBe("MKV/26-27/000001");
    expect(await seq.next("invoice", tx, new Date("2026-03-31T17:30:00Z"))).toBe("MKV/25-26/000002");
    expect(calls.map((c) => c.year)).toEqual([2025, 2026, 2025]);
  });

  it("keeps its own counter, apart from the old calendar-year invoice numbers", async () => {
    const { tx, calls } = fakeTx();
    await service().next("invoice", tx, new Date("2026-06-10T05:00:00Z"));
    expect(calls[0]!.key).toBe("invoice-fy");
  });

  it("leaves other numbers as they were", async () => {
    const { tx } = fakeTx();
    const seq = service();
    expect(await seq.next("customer", tx)).toBe("MKC-000001");
    expect(await seq.next("itinerary", tx)).toBe("QT-1");
    expect(await seq.next("booking", tx)).toMatch(/^MKB-\d\d-000001$/);
  });
});
