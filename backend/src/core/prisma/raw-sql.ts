import { Prisma } from "@prisma/client";

/**
 * Small pieces for the queries that total money in the database. Values are always passed as parameters; only the fixed
 * table aliases and the column names listed by the caller are written into the SQL text.
 */

/** A `Date` as the database stores moments: UTC, without a timezone. Independent of the database server's timezone. */
export const sqlMoment = (date: Date) => Prisma.sql`${date.toISOString()}::timestamp`;

/** A `YYYY-MM-DD` calendar date. */
export const sqlDate = (ymd: string) => Prisma.sql`${ymd}::date`;

/** The India calendar day of a stored moment. India is UTC+5:30 all year. */
export const sqlIstDay = (column: Prisma.Sql) => Prisma.sql`(${column} + interval '330 minutes')::date`;

/** `%needle%` for LIKE, with the needle's own `%`, `_` and `\` taken literally, so a search finds exactly what was typed. */
export const likeContains = (needle: string) => `%${needle.replace(/[\\%_]/g, "\\$&")}%`;

/** Joins the conditions that are present. `value && Prisma.sql\`…\`` leaves one out when the value is missing. */
export const sqlAnd = (parts: (Prisma.Sql | "" | false | null | undefined)[]) => {
  const present = parts.filter((p): p is Prisma.Sql => Boolean(p));
  return present.length ? Prisma.sql`(${Prisma.join(present, " AND ")})` : Prisma.sql`TRUE`;
};

const sqlOr = (parts: Prisma.Sql[]) => (parts.length ? Prisma.sql`(${Prisma.join(parts, " OR ")})` : Prisma.sql`FALSE`);

/** Sums and counts come back from Postgres as `bigint` (or `numeric`); money here always fits a JavaScript number exactly. */
export const toNumber = (value: bigint | number | string | Prisma.Decimal | null | undefined) => (value == null ? 0 : Number(value));

export type ScopeColumns = Record<string, "uuid" | "text">;

/**
 * Turns the record-level filter that the permission rules produce (`accessibleBy(ability).Booking`) into SQL, so a raw
 * query is limited exactly as the ordinary ones are, from the same rules.
 *
 * It understands only what the rules use today: AND, OR, NOT, equality, `equals` and `in`, on the columns listed.
 * Anything else throws, so a new kind of rule stops the report instead of quietly showing too much.
 */
export function scopeSql(where: unknown, alias: string, columns: ScopeColumns): Prisma.Sql {
  const refuse = (what: string): never => {
    throw new Error(`Cannot apply the permission rule to this query: ${what}`);
  };
  const walk = (node: unknown): Prisma.Sql => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return refuse("unexpected shape");
    return sqlAnd(
      Object.entries(node as Record<string, unknown>).map(([key, value]) => {
        if (value === undefined) return refuse(`${key} is undefined`);
        const list = () => (Array.isArray(value) ? value : [value]);
        if (key === "AND") return sqlAnd(list().map(walk));
        if (key === "OR") return sqlOr(list().map(walk));
        // IS NOT TRUE rather than NOT: a rule about an empty column must not make the whole row "unknown".
        if (key === "NOT") return sqlAnd(list().map((item) => Prisma.sql`(${walk(item)}) IS NOT TRUE`));
        return field(key, value);
      }),
    );
  };
  const field = (name: string, value: unknown): Prisma.Sql => {
    const type = columns[name] ?? refuse(`unknown field ${name}`);
    const column = Prisma.raw(`${alias}."${name}"`);
    const param = (v: unknown) => {
      if (typeof v !== "string") return refuse(`${name} compared with ${typeof v}`);
      return type === "uuid" ? Prisma.sql`${v}::uuid` : Prisma.sql`${v}`;
    };
    const left = type === "uuid" ? column : Prisma.sql`${column}::text`;
    const equals = (v: unknown) => (v === null ? Prisma.sql`${column} IS NULL` : Prisma.sql`${left} = ${param(v)}`);

    if (value === null || typeof value === "string") return equals(value);
    if (typeof value !== "object" || Array.isArray(value)) return refuse(`${name} has an unexpected value`);
    const operators = Object.entries(value as Record<string, unknown>);
    if (operators.length === 0) return refuse(`${name} has no condition`);
    return sqlAnd(
      operators.map(([operator, operand]) => {
        if (operator === "equals") return equals(operand);
        if (operator === "in" && Array.isArray(operand)) return sqlOr(operand.map(equals));
        return refuse(`${name} uses ${operator}`);
      }),
    );
  };
  return walk(where);
}

export const BOOKING_SCOPE: ScopeColumns = { id: "uuid", ownerId: "uuid", partnerId: "uuid", customerId: "uuid", status: "text" };
export const LEAD_SCOPE: ScopeColumns = { id: "uuid", ownerId: "uuid", accountantId: "uuid", partnerId: "uuid", customerId: "uuid", stage: "text" };
export const INVOICE_SCOPE: ScopeColumns = { id: "uuid", customerId: "uuid", bookingId: "uuid", status: "text" };
