import { accessibleBy } from "@casl/prisma";
import { Prisma } from "@prisma/client";
import { STAFF_FEATURES, STAFF_ROLES } from "@mashkoor/shared";
import { AbilityFactory } from "../rbac/ability.factory";
import { BOOKING_SCOPE, INVOICE_SCOPE, LEAD_SCOPE, likeContains, scopeSql, sqlAnd } from "./raw-sql";

const text = (sql: Prisma.Sql) => ({ sql: sql.sql, values: sql.values });
const scope = (where: unknown) => text(scopeSql(where, "b", BOOKING_SCOPE));

describe("applying permission rules to raw queries", () => {
  it("limits to the owner's own and unowned records, with the ids passed as values", () => {
    const out = scope({ OR: [{ ownerId: "u-1" }, { ownerId: null }] });
    expect(out.sql).toBe('(((b."ownerId" = ?::uuid) OR (b."ownerId" IS NULL)))');
    expect(out.values).toEqual(["u-1"]);
  });

  it("treats an empty rule as everything, and an empty choice as nothing", () => {
    expect(scope({}).sql).toBe("TRUE");
    expect(scope({ OR: [] }).sql).toContain("FALSE");
  });

  it("keeps rows whose column is empty when a rule forbids one value", () => {
    expect(scope({ AND: [{ NOT: { ownerId: "u-1" } }] }).sql).toContain("IS NOT TRUE");
  });

  it.each([
    ["a field it doesn't know", { createdById: "u-1" }],
    ["an operator it doesn't know", { ownerId: { gt: "u-1" } }],
    ["a relation", { customer: { is: { partnerId: "p" } } }],
    ["a missing value", { ownerId: undefined }],
    ["a value of the wrong type", { ownerId: 5 }],
    ["an empty condition", { ownerId: {} }],
    ["a list", [{ ownerId: "u-1" }]],
  ])("refuses %s, rather than showing more than allowed", (_label, where) => {
    expect(() => scope(where)).toThrow(/permission rule/);
  });

  it("never writes a value into the query text", () => {
    const out = scope({ status: { in: ["CONFIRMED", "'; DROP TABLE x; --"] } });
    expect(out.sql).not.toContain("DROP");
    expect(out.values).toHaveLength(2);
  });

  it("understands the rules of every staff role for every record it is used on", () => {
    const abilities = new AbilityFactory();
    for (const role of STAFF_ROLES) {
      const ability = abilities.forUser({ id: "0199-u", role, portal: "admin", partnerId: null, customerId: null, features: [...STAFF_FEATURES] });
      for (const [subject, columns] of [["Booking", BOOKING_SCOPE], ["Lead", LEAD_SCOPE], ["Invoice", INVOICE_SCOPE]] as const) {
        if (!ability.can("read", subject)) continue;
        expect(() => scopeSql(accessibleBy(ability)[subject], "x", columns)).not.toThrow();
      }
    }
  });

  it("gives a sales agent a narrower booking rule than an operations manager", () => {
    const abilities = new AbilityFactory();
    const rule = (role: "SALES_AGENT" | "OPS_MANAGER") => text(scopeSql(accessibleBy(abilities.forUser({ id: "agent", role, portal: "admin", partnerId: null, customerId: null, features: [...STAFF_FEATURES] })).Booking, "b", BOOKING_SCOPE));
    expect(rule("SALES_AGENT").values).toContain("agent");
    expect(rule("OPS_MANAGER").values).toEqual([]);
  });
});

describe("search text", () => {
  it("takes wildcard characters literally", () => {
    expect(likeContains("100%_a\\b")).toBe("%100\\%\\_a\\\\b%");
  });

  it("leaves out conditions that aren't there", () => {
    expect(sqlAnd([undefined, false, "", null]).sql).toBe("TRUE");
  });
});
