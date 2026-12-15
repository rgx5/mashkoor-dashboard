import { Injectable } from "@nestjs/common";
import { supplierNameKey, type Paginated, type SupplierData, type SupplierDetail, type SupplierListQuery, type SupplierMatchData, type SupplierRow, type SupplierUpdateData, type UnmatchedSupplierName } from "@mashkoor/shared";
import { Prisma, type FinanceCategory, type Supplier } from "@prisma/client";
import { paginate, toDateOnly, toIso } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { toNumber } from "../../../core/prisma/raw-sql";
import { AbilityFactory } from "../../../core/rbac/ability.factory";

/** The accounts entries whose payee is a supplier. */
const SUPPLIER_CATEGORIES: FinanceCategory[] = ["SUPPLIER_PAYMENT", "SUPPLIER_REFUND"];
/** The typed name, compared the way `supplierNameKey` compares it. */
const NAME_KEY_SQL = Prisma.sql`lower(regexp_replace(btrim("party"), '\\s+', ' ', 'g'))`;

const toRow = (s: Supplier): SupplierRow => ({
  id: s.id,
  refNo: s.refNo,
  name: s.name,
  type: s.type,
  contactName: s.contactName,
  phone: s.phone,
  email: s.email,
  city: s.city,
  gstin: s.gstin,
  pan: s.pan,
  paymentTermsDays: s.paymentTermsDays,
  notes: s.notes,
  archivedAt: toIso(s.archivedAt),
  createdAt: toIso(s.createdAt)!,
});

/**
 * Supplier records, and tying the names typed on past supplier payments to them. A record is archived, never deleted;
 * linking a name changes no amount and can be undone.
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
  ) {}

  async list(query: SupplierListQuery): Promise<Paginated<SupplierRow>> {
    const q = query.q;
    const where: Prisma.SupplierWhereInput = {
      AND: [
        { archivedAt: query.archived ? { not: null } : null },
        query.type ? { type: query.type } : {},
        q
          ? {
              OR: [
                { name: { contains: q, mode: "insensitive" } },
                { refNo: { contains: q, mode: "insensitive" } },
                { city: { contains: q, mode: "insensitive" } },
                { contactName: { contains: q, mode: "insensitive" } },
                { phone: { contains: q } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await this.prisma.$transaction([this.prisma.supplier.findMany({ where, orderBy: { name: "asc" }, ...paginate(query.page, query.pageSize) }), this.prisma.supplier.count({ where })]);
    return { data: rows.map(toRow), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  async get(actor: RequestUser, id: string): Promise<SupplierDetail> {
    const supplier = await this.find(id);
    // Money paid is for those who see the accounts; the rest of the record is not.
    const seesAccounts = this.abilities.forUser(actor).can("read", "FinanceEntry");
    const [bookingItems, sums, names] = await Promise.all([
      this.prisma.bookingItem.count({ where: { supplierId: id } }),
      seesAccounts ? this.prisma.financeEntry.groupBy({ by: ["direction"], where: { supplierId: id }, _sum: { amount: true }, _count: true }) : Promise.resolve(null),
      seesAccounts ? this.prisma.financeEntry.findMany({ where: { supplierId: id, party: { not: null } }, distinct: ["party"], select: { party: true }, orderBy: { party: "asc" }, take: 50 }) : Promise.resolve([]),
    ]);
    return {
      ...toRow(supplier),
      bookingItems,
      accounts: sums
        ? {
            entries: sums.reduce((n, s) => n + s._count, 0),
            paid: sums.reduce((n, s) => n + (s.direction === "OUT" ? 1 : -1) * (s._sum.amount ?? 0), 0),
          }
        : null,
      linkedNames: names.map((n) => n.party!),
    };
  }

  async create(actor: RequestUser, input: SupplierData): Promise<SupplierRow> {
    const nameKey = supplierNameKey(input.name);
    await this.assertNameFree(nameKey);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const supplier = await tx.supplier.create({ data: { ...input, nameKey, refNo: await this.sequences.next("supplier", tx), createdById: actor.id } });
        await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "supplier.created", entityType: "Supplier", entityId: supplier.id, after: { refNo: supplier.refNo, name: supplier.name, type: supplier.type } }, tx);
        return supplier;
      });
      return toRow(created);
    } catch (error) {
      throw this.nameTaken(error);
    }
  }

  async update(actor: RequestUser, id: string, input: SupplierUpdateData): Promise<SupplierRow> {
    const before = await this.find(id);
    const nameKey = input.name === undefined ? undefined : supplierNameKey(input.name);
    if (nameKey && nameKey !== before.nameKey) await this.assertNameFree(nameKey);
    try {
      const after = await this.prisma.supplier.update({ where: { id }, data: { ...input, nameKey } });
      // The fields that changed, with the name and tax numbers kept before and after.
      const kept = (s: Supplier) => ({ name: s.name, gstin: s.gstin, pan: s.pan, paymentTermsDays: s.paymentTermsDays });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "supplier.updated", entityType: "Supplier", entityId: id, before: kept(before), after: { ...kept(after), fields: Object.keys(input) } });
      return toRow(after);
    } catch (error) {
      throw this.nameTaken(error);
    }
  }

  async setArchived(actor: RequestUser, id: string, archived: boolean): Promise<SupplierRow> {
    const before = await this.find(id);
    if (Boolean(before.archivedAt) === archived) return toRow(before);
    const after = await this.prisma.supplier.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: archived ? "supplier.archived" : "supplier.restored", entityType: "Supplier", entityId: id, after: { name: after.name } });
    return toRow(after);
  }

  // ─── Names typed on past payments ─────────────────────────────────────────

  /** Names on supplier payments and refunds that no record is linked to, the most money first. */
  async unmatched(): Promise<UnmatchedSupplierName[]> {
    const rows = await this.prisma.$queryRaw<{ key: string; name: string; entries: bigint; paid: bigint; last: Date }[]>(Prisma.sql`
      SELECT ${NAME_KEY_SQL} AS key, MIN(btrim("party")) AS name, COUNT(*) AS entries,
        SUM(CASE WHEN "direction" = 'OUT' THEN "amount" ELSE -"amount" END) AS paid, MAX("entryDate") AS last
      FROM "FinanceEntry"
      WHERE "supplierId" IS NULL AND btrim(COALESCE("party", '')) <> '' AND "category"::text IN (${Prisma.join(SUPPLIER_CATEGORIES)})
      GROUP BY 1 ORDER BY paid DESC, key LIMIT 200`);
    const known = rows.length ? await this.prisma.supplier.findMany({ where: { nameKey: { in: rows.map((r) => r.key) }, archivedAt: null }, select: { id: true, name: true, nameKey: true } }) : [];
    const byKey = new Map(known.map((s) => [s.nameKey, { id: s.id, name: s.name }]));
    return rows.map((r) => ({ name: r.name, entries: toNumber(r.entries), paid: toNumber(r.paid), lastDate: toDateOnly(r.last)!, suggestion: byKey.get(r.key) ?? null }));
  }

  /** Links every unlinked supplier payment and refund typed with this name (however it was capitalised or spaced). */
  async link(actor: RequestUser, input: SupplierMatchData): Promise<{ linked: number }> {
    const supplier = await this.find(input.supplierId);
    if (supplier.archivedAt) throw AppError.conflict("This supplier is archived. Restore it before linking payments to it.");
    const key = supplierNameKey(input.name);
    return this.prisma.$transaction(async (tx) => {
      const linked = await tx.$executeRaw(Prisma.sql`
        UPDATE "FinanceEntry" SET "supplierId" = ${supplier.id}::uuid
        WHERE "supplierId" IS NULL AND ${NAME_KEY_SQL} = ${key} AND "category"::text IN (${Prisma.join(SUPPLIER_CATEGORIES)})`);
      if (linked === 0) throw AppError.conflict("No unlinked payments carry that name any more. Refresh and try again.");
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "supplier.name_linked", entityType: "Supplier", entityId: supplier.id, after: { name: input.name, entries: linked } }, tx);
      return { linked };
    });
  }

  /** Undoes a link: the entries with this name go back to having only the typed name. */
  async unlink(actor: RequestUser, input: SupplierMatchData): Promise<{ unlinked: number }> {
    const supplier = await this.find(input.supplierId);
    const key = supplierNameKey(input.name);
    return this.prisma.$transaction(async (tx) => {
      const unlinked = await tx.$executeRaw(Prisma.sql`UPDATE "FinanceEntry" SET "supplierId" = NULL WHERE "supplierId" = ${supplier.id}::uuid AND ${NAME_KEY_SQL} = ${key}`);
      if (unlinked === 0) throw AppError.conflict("No payments with that name are linked to this supplier.");
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "supplier.name_unlinked", entityType: "Supplier", entityId: supplier.id, after: { name: input.name, entries: unlinked } }, tx);
      return { unlinked };
    });
  }

  private async find(id: string) {
    const supplier = await this.prisma.supplier.findUnique({ where: { id } });
    if (!supplier) throw AppError.notFound("Supplier");
    return supplier;
  }

  private async assertNameFree(nameKey: string) {
    const existing = await this.prisma.supplier.findUnique({ where: { nameKey }, select: { name: true, refNo: true, archivedAt: true } });
    if (existing) throw AppError.conflict(`${existing.name} (${existing.refNo}) already exists${existing.archivedAt ? ", archived. Restore it instead" : ""}.`);
  }

  /** Two people adding the same name at once: the database lets one through, and the other is told why. */
  private nameTaken(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" ? AppError.conflict("A supplier with this name already exists.") : error;
  }
}
