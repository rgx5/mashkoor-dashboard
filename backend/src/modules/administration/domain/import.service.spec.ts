import { IMPORT_FIELDS, suggestImportMapping, type ImportEntity } from "@mashkoor/shared";
import type { RequestUser } from "../../../core/auth/request-user";
import { ImportService } from "./import.service";

const actor = { id: "u1", portal: "admin" } as RequestUser;

function build(overrides: { canCreate?: boolean; existingCustomer?: boolean; existingContact?: boolean } = {}) {
  const created: { kind: string; data: Record<string, unknown> }[] = [];
  const abilities = { forUser: () => ({ can: () => overrides.canCreate ?? true }) };
  const customers = {
    findDuplicates: async () => (overrides.existingCustomer ? [{ fullName: "Old Customer", refNo: "TVC-000001" }] : []),
    create: async (_a: unknown, data: Record<string, unknown>) => void created.push({ kind: "customer", data }),
  };
  const leads = { create: async (_a: unknown, data: Record<string, unknown>) => void created.push({ kind: "lead", data }) };
  const contacts = {
    findDuplicate: async () => (overrides.existingContact ? { id: "c1", name: "Old Contact" } : null),
    create: async (_a: unknown, data: Record<string, unknown>) => void created.push({ kind: "contact", data }),
  };
  const service = new ImportService(abilities as never, customers as never, leads as never, contacts as never);
  return { service, created };
}

const run = (service: ImportService, entity: ImportEntity, rows: Record<string, string>[], commit = false) => service.run(actor, { entity, commit, rows });

describe("suggestImportMapping", () => {
  it("matches common spreadsheet headings to fields", () => {
    expect(suggestImportMapping("customers", ["Full Name", "Mobile No.", "E-mail ID", "Town", "Remarks"])).toEqual(["name", "phone", "email", "city", "notes"]);
  });

  it("leaves unknown headings unmapped", () => {
    expect(suggestImportMapping("leads", ["Name", "Favourite colour"])).toEqual(["name", null]);
  });

  it("offers each field to only one column", () => {
    expect(suggestImportMapping("customers", ["Phone", "Mobile"])).toEqual(["phone", null]);
  });

  it("is consistent: every field's own key and label map back to itself", () => {
    for (const entity of ["customers", "leads", "contacts"] as const) {
      for (const field of IMPORT_FIELDS[entity]) {
        expect(suggestImportMapping(entity, [field.label])).toEqual([field.key]);
        expect(suggestImportMapping(entity, [field.key])).toEqual([field.key]);
      }
    }
  });
});

describe("ImportService", () => {
  it("previews without creating anything", async () => {
    const { service, created } = build();
    const result = await run(service, "customers", [{ name: "Ayesha Khan", phone: "9820012345" }]);
    expect(result).toMatchObject({ committed: false, total: 1, valid: 1, invalid: 0, imported: 0 });
    expect(created).toHaveLength(0);
  });

  it("creates the valid rows on commit and reports the bad ones", async () => {
    const { service, created } = build();
    const result = await run(service, "customers", [{ name: "Ayesha Khan", phone: "9820012345" }, { name: "No Phone", phone: "" }], true);
    expect(result).toMatchObject({ committed: true, imported: 1, invalid: 1 });
    expect(result.rows[1]!.status).toBe("invalid");
    expect(created).toHaveLength(1);
  });

  it("reads rows keyed by the file's own headings too", async () => {
    const { service } = build();
    const result = await run(service, "customers", [{ "Full Name": "Ayesha Khan", "Mobile No": "9820012345" }]);
    expect(result.valid).toBe(1);
  });

  it("flags a customer who already exists", async () => {
    const { service } = build({ existingCustomer: true });
    const result = await run(service, "customers", [{ name: "Ayesha Khan", phone: "9820012345" }]);
    expect(result.rows[0]).toMatchObject({ status: "duplicate" });
    expect(result.duplicates).toBe(1);
  });

  it("flags a phone repeated inside the file", async () => {
    const { service } = build();
    const result = await run(service, "leads", [{ name: "A One", phone: "9820012345" }, { name: "B Two", phone: "9820012345" }]);
    expect(result.rows.map((r) => r.status)).toEqual(["valid", "duplicate"]);
  });

  it("imports contacts, defaulting the type", async () => {
    const { service, created } = build();
    const result = await run(service, "contacts", [{ name: "Rahul Verma", phone: "9811122233", company: "Hotel Example" }], true);
    expect(result.imported).toBe(1);
    expect(created[0]).toMatchObject({ kind: "contact", data: { name: "Rahul Verma", type: "GENERAL", company: "Hotel Example" } });
  });

  it("rejects a contact with neither phone nor email, and a bad type", async () => {
    const { service } = build();
    const result = await run(service, "contacts", [{ name: "Nobody" }, { name: "Bad Type", phone: "9811122233", type: "WIZARD" }]);
    expect(result.rows.map((r) => r.status)).toEqual(["invalid", "invalid"]);
    expect(result.rows[1]!.errors[0]).toMatch(/type/);
  });

  it("skips a contact that is already in the rolodex", async () => {
    const { service } = build({ existingContact: true });
    const result = await run(service, "contacts", [{ name: "Rahul Verma", phone: "9811122233" }]);
    expect(result.rows[0]!.status).toBe("duplicate");
  });

  it("refuses a user who may not create that kind of record", async () => {
    const { service } = build({ canCreate: false });
    await expect(run(service, "contacts", [{ name: "Rahul Verma", phone: "9811122233" }])).rejects.toBeTruthy();
  });
});
