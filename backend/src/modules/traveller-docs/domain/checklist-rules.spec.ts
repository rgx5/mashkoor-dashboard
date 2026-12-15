import { itemStatus, sniffDocument, validUntilNeeded } from "./checklist-rules";

const trip = { travelFrom: new Date("2027-02-10"), travelTo: new Date("2027-02-17") };
const approved = (expiresOn: string | null) => ({ status: "APPROVED" as const, expiresOn: expiresOn ? new Date(expiresOn) : null });

describe("traveller document rules", () => {
  it("wants a passport valid six months past departure", () => {
    expect(validUntilNeeded("PASSPORT", trip).toISOString().slice(0, 10)).toBe("2027-08-10");
    expect(itemStatus("PASSPORT", approved("2027-08-09"), trip)).toBe("EXPIRED");
    expect(itemStatus("PASSPORT", approved("2027-08-10"), trip)).toBe("APPROVED");
  });

  it("wants other documents valid to the end of the trip", () => {
    expect(itemStatus("VACCINATION", approved("2027-02-16"), trip)).toBe("EXPIRED");
    expect(itemStatus("VACCINATION", approved("2027-02-17"), trip)).toBe("APPROVED");
    expect(itemStatus("PHOTO", approved(null), trip)).toBe("APPROVED");
  });

  it("shows an empty line as missing and keeps review states", () => {
    expect(itemStatus("PHOTO", null, trip)).toBe("REQUESTED");
    expect(itemStatus("PHOTO", { status: "UPLOADED", expiresOn: null }, trip)).toBe("UPLOADED");
    expect(itemStatus("PHOTO", { status: "REJECTED", expiresOn: null }, trip)).toBe("REJECTED");
  });

  it("recognises files by their content", () => {
    expect(sniffDocument(Buffer.from("%PDF-1.7 ........"))).toBe("application/pdf");
    expect(sniffDocument(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(8)]))).toBe("image/heic");
    expect(sniffDocument(Buffer.from("<html><script>x</script>"))).toBeNull();
  });
});
