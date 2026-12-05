import { amountInWords, computeGst, financialYear, gstinCheckChar, GST_STATES, gstStateName, isValidGstin, itineraryTotal, lineTotal, normalizeGstin, stateCodeFromGstin, stateCodeFromName } from "@mashkoor/shared";

/** Builds a structurally valid GSTIN with the correct check character, so tests don't depend on real registrations. */
const makeGstin = (stateCode: string, body = "AABCU9603R1Z") => {
  const first14 = `${stateCode}${body}`;
  return first14 + gstinCheckChar(first14);
};

describe("GSTIN", () => {
  it("accepts a published, real-format GSTIN and any with a correct check character", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin(makeGstin("27"))).toBe(true);
    expect(isValidGstin(makeGstin("07", "ABCDE1234F1Z"))).toBe(true);
  });

  it("is forgiving about case and spaces", () => {
    expect(isValidGstin(" 27aapfu0939f1zv ")).toBe(true);
    expect(normalizeGstin(" 27aapfu 0939f1zv ")).toBe("27AAPFU0939F1ZV");
  });

  it("rejects a wrong check character, a wrong length, a bad shape and an unknown state", () => {
    expect(isValidGstin("27AAPFU0939F1ZX")).toBe(false);
    expect(isValidGstin("27AAPFU0939F1Z")).toBe(false);
    expect(isValidGstin("27AAPFU0939F1ZVV")).toBe(false);
    expect(isValidGstin("AAAAAAAAAAAAAAA")).toBe(false);
    expect(isValidGstin(makeGstin("28"))).toBe(false); // 28 is no longer a state code
    expect(isValidGstin("")).toBe(false);
    expect(isValidGstin(null)).toBe(false);
  });

  it("reads the state from the first two digits", () => {
    expect(stateCodeFromGstin("27AAPFU0939F1ZV")).toBe("27");
    expect(stateCodeFromGstin(makeGstin("29"))).toBe("29");
    expect(stateCodeFromGstin("not a gstin")).toBeNull();
    expect(stateCodeFromGstin(undefined)).toBeNull();
  });
});

describe("states", () => {
  it("finds a state code from a name however it is written", () => {
    expect(stateCodeFromName("Maharashtra")).toBe("27");
    expect(stateCodeFromName("  tamil nadu ")).toBe("33");
    expect(stateCodeFromName("Jammu and Kashmir")).toBe("01");
    expect(stateCodeFromName("Andaman & Nicobar Islands")).toBe("35");
    expect(stateCodeFromName("Atlantis")).toBeNull();
    expect(stateCodeFromName(null)).toBeNull();
  });

  it("names a code, and every listed code has a name", () => {
    expect(gstStateName("27")).toBe("Maharashtra");
    expect(gstStateName("00")).toBeNull();
    expect(Object.keys(GST_STATES).every((c) => /^\d{2}$/.test(c))).toBe(true);
  });
});

describe("splitting GST", () => {
  const lines = [
    { quantity: 2, unitPrice: 10_000, discount: 0, taxPercent: 5 },
    { quantity: 1, unitPrice: 20_000, discount: 2_000, taxPercent: 18 },
    { quantity: 1, unitPrice: 5_000, discount: 0, taxPercent: 0 },
  ];

  it("within one state: half CGST, half SGST, grouped by rate", () => {
    const gst = computeGst(lines, { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: "27" });
    expect(gst.mode).toBe("INTRA");
    expect(gst.byRate.map((r) => [r.rate, r.taxable, r.cgst, r.sgst, r.igst])).toEqual([
      [0, 5_000, 0, 0, 0],
      [5, 20_000, 500, 500, 0],
      [18, 18_000, 1_620, 1_620, 0],
    ]);
    expect(gst).toMatchObject({ taxable: 43_000, cgst: 2_120, sgst: 2_120, igst: 0, tax: 4_240 });
  });

  it("between states: all IGST", () => {
    const gst = computeGst(lines, { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: "29" });
    expect(gst.mode).toBe("INTER");
    expect(gst).toMatchObject({ cgst: 0, sgst: 0, igst: 4_240, tax: 4_240 });
  });

  it("defaults the place of supply to the seller's own state", () => {
    expect(computeGst(lines, { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: null }).mode).toBe("INTRA");
  });

  it("for a seller who isn't registered, shows the tax as one figure with no split", () => {
    const gst = computeGst(lines, { sellerStateCode: null, sellerRegistered: false, placeOfSupplyCode: "29" });
    expect(gst.mode).toBe("NONE");
    expect(gst).toMatchObject({ cgst: 0, sgst: 0, igst: 0, tax: 4_240, taxable: 43_000 });
  });

  it("always reconciles with the invoice's own total, odd rupees included", () => {
    const odd = [
      { quantity: 1, unitPrice: 1_010, taxPercent: 5 }, // 50.5 tax -> 51 after rounding
      { quantity: 3, unitPrice: 333, taxPercent: 12 },
      { quantity: 1, unitPrice: 999, discount: 1, taxPercent: 18 },
      { quantity: 7, unitPrice: 1_234, taxPercent: 5 },
    ];
    for (const place of ["27", "29"]) {
      const gst = computeGst(odd, { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: place });
      expect(gst.taxable + gst.tax).toBe(odd.reduce((sum, l) => sum + lineTotal(l), 0));
      expect(gst.cgst + gst.sgst + gst.igst).toBe(gst.tax);
      expect(gst.byRate.every((r) => r.cgst + r.sgst + r.igst === r.tax)).toBe(true);
    }
    const intra = computeGst([{ quantity: 1, unitPrice: 1_010, taxPercent: 5 }], { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: "27" });
    expect([intra.cgst, intra.sgst]).toEqual([25, 26]); // the odd rupee goes to SGST
  });

  it("agrees with the invoice total a customer is actually asked to pay", () => {
    const gst = computeGst(lines, { sellerStateCode: "27", sellerRegistered: true, placeOfSupplyCode: "27" });
    expect(gst.taxable + gst.tax).toBe(itineraryTotal(lines, 0));
  });
});

describe("amount in words", () => {
  it("uses the Indian system", () => {
    expect(amountInWords(0)).toBe("Rupees Zero Only");
    expect(amountInWords(1)).toBe("Rupees One Only");
    expect(amountInWords(19)).toBe("Rupees Nineteen Only");
    expect(amountInWords(40)).toBe("Rupees Forty Only");
    expect(amountInWords(115)).toBe("Rupees One Hundred Fifteen Only");
    expect(amountInWords(1_000)).toBe("Rupees One Thousand Only");
    expect(amountInWords(18_500)).toBe("Rupees Eighteen Thousand Five Hundred Only");
    expect(amountInWords(100_000)).toBe("Rupees One Lakh Only");
    expect(amountInWords(405_000)).toBe("Rupees Four Lakh Five Thousand Only");
    expect(amountInWords(12_345_678)).toBe("Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only");
    expect(amountInWords(250_000_000)).toBe("Rupees Twenty Five Crore Only");
  });

  it("copes with negatives and fractions", () => {
    expect(amountInWords(-2_500)).toBe("Minus Rupees Two Thousand Five Hundred Only");
    expect(amountInWords(99.6)).toBe("Rupees One Hundred Only");
  });
});

describe("financial year", () => {
  it("runs from 1 April to 31 March", () => {
    expect(financialYear("2026-03-31")).toEqual({ label: "25-26", startYear: 2025 });
    expect(financialYear("2026-04-01")).toEqual({ label: "26-27", startYear: 2026 });
    expect(financialYear("2026-12-31")).toEqual({ label: "26-27", startYear: 2026 });
    expect(financialYear("2027-01-01")).toEqual({ label: "26-27", startYear: 2026 });
    expect(financialYear("2027-03-31")).toEqual({ label: "26-27", startYear: 2026 });
    expect(financialYear("2099-04-01")).toEqual({ label: "99-00", startYear: 2099 });
  });
});
