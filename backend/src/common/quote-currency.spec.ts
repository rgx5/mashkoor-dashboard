import { convertInstalments, formatMoney, isForeignQuote, quoteFactor, quoteFinalAmount } from "@mashkoor/shared";

const sar = { quoteCurrency: "SAR", quoteFxRate: 22.5, quoteAmount: null };

describe("quotation final amount in another currency", () => {
  it("leaves a rupee quotation alone", () => {
    const inr = { quoteCurrency: "INR", quoteFxRate: null, quoteAmount: null };
    expect(isForeignQuote(inr)).toBe(false);
    expect(quoteFinalAmount(102000, inr)).toBe(102000);
    expect(quoteFactor(102000, inr)).toBe(1);
  });

  it("converts the rupee total at the saved rate", () => {
    expect(quoteFinalAmount(102000, sar)).toBe(4533.33);
  });

  it("uses a typed final amount over the converted one, and every figure follows it", () => {
    const typed = { ...sar, quoteAmount: 4500 };
    expect(quoteFinalAmount(102000, typed)).toBe(4500);
    expect(102000 * quoteFactor(102000, typed)).toBeCloseTo(4500, 8);
  });

  it("makes instalments that cover the whole price add up exactly", () => {
    const out = convertInstalments([{ amount: 34000 }, { amount: 34000 }, { amount: 34000 }], 102000, sar);
    expect(out.map((p) => p.amount)).toEqual([1511.11, 1511.11, 1511.11]);
    expect(out.reduce((n, p) => n + p.amount, 0)).toBeCloseTo(4533.33, 8);
  });

  it("prints money with the currency code", () => {
    expect(formatMoney(4533.3, "SAR")).toBe("SAR 4,533.30");
    expect(formatMoney(102000, "INR")).toBe("₹1,02,000");
  });
});
