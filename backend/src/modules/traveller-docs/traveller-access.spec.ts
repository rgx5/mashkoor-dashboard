import { STAFF_FEATURES, type Role } from "@mashkoor/shared";
import { AbilityFactory } from "../../core/rbac/ability.factory";

const ACTIONS = ["read", "create", "reveal", "update", "delete"] as const;
const person = (role: Role, features: readonly string[]) => ({
  id: "u-1",
  role,
  portal: role.startsWith("PARTNER") ? "b2b" : role === "CUSTOMER" ? "b2c" : "admin",
  partnerId: role.startsWith("PARTNER") ? "p-1" : null,
  customerId: role === "CUSTOMER" ? "c-1" : null,
  features: [...features],
});
const allowed = (role: Role, features: readonly string[] = STAFF_FEATURES) => {
  const ability = new AbilityFactory().forUser(person(role, features) as never);
  return ACTIONS.filter((action) => ability.can(action, "TravellerDocument"));
};

describe("who may use traveller documents", () => {
  it.each([
    ["SUPER_ADMIN", ["read", "create", "reveal", "update", "delete"]],
    ["OPS_MANAGER", ["read", "create", "reveal", "update", "delete"]],
    ["VISA_DOCS", ["read", "create", "reveal", "update", "delete"]],
    // Sales asks for documents and uploads what customers send, but never opens a passport.
    ["SALES_AGENT", ["read", "create"]],
    ["SUPPORT", ["read"]],
    ["ACCOUNTS", []],
    ["CONTENT", []],
    ["PARTNER_ADMIN", []],
    ["CUSTOMER", []],
  ] as const)("%s", (role, actions) => {
    expect(allowed(role)).toEqual(actions);
  });

  it("gives staff nothing until the bookings area is switched on", () => {
    expect(allowed("VISA_DOCS", [])).toEqual([]);
    expect(allowed("VISA_DOCS", ["bookings"])).toContain("reveal");
  });
});
