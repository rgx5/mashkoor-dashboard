import { HttpStatus, Injectable } from "@nestjs/common";
import { ERROR_CODES, istYmd, type PeriodLockData, type PeriodLockView } from "@mashkoor/shared";
import { Prisma } from "@prisma/client";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { holdPeriodLock, PERIOD_LOCK_KEY, readPeriodLock, type StoredPeriodLock } from "../../../core/books/period-lock";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";

const invalid = (message: string, field: string) => new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_FAILED, message, [{ path: field, message }]);

/** Closing the books up to a date, and reopening them. */
@Injectable()
export class PeriodLockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly audit: AuditService,
  ) {}

  async view(): Promise<PeriodLockView> {
    return this.toView(await readPeriodLock(this.prisma));
  }

  /**
   * Closing, or moving the date forward, needs the accounts. Moving it back or removing it lets old figures change again, so
   * only an administrator may, and must say why.
   */
  async set(actor: RequestUser, input: PeriodLockData): Promise<PeriodLockView> {
    // Today stays open: money verified now is dated today, and must always have somewhere to go.
    if (input.lockedThrough && input.lockedThrough >= istYmd()) throw invalid("The books can only be closed up to a day before today", "lockedThrough");

    const saved = await this.prisma.$transaction(async (tx) => {
      await holdPeriodLock(tx);
      const current = await readPeriodLock(tx);
      if (current.lockedThrough === input.lockedThrough) return current;

      const reopening = current.lockedThrough !== null && (input.lockedThrough === null || input.lockedThrough < current.lockedThrough);
      if (reopening) {
        if (!this.abilities.forUser(actor).can("manage", "FinanceEntry")) throw AppError.forbidden("Only an administrator can reopen closed books");
        if (!input.reason || input.reason.length < 3) throw invalid("Say why the books are being reopened", "reason");
      }
      const next: StoredPeriodLock = { lockedThrough: input.lockedThrough, changedAt: new Date().toISOString(), changedById: actor.id };
      const value = next as unknown as Prisma.InputJsonValue;
      await tx.setting.upsert({ where: { key: PERIOD_LOCK_KEY }, create: { key: PERIOD_LOCK_KEY, value, updatedById: actor.id }, update: { value, updatedById: actor.id } });
      await this.audit.record(
        {
          actorId: actor.id,
          portal: actor.portal,
          action: reopening ? "accounts.books_reopened" : "accounts.books_closed",
          entityType: "Setting",
          before: { lockedThrough: current.lockedThrough },
          after: { lockedThrough: next.lockedThrough, ...(input.reason ? { reason: input.reason } : {}) },
        },
        tx,
      );
      return next;
    });
    return this.toView(saved);
  }

  private async toView(lock: StoredPeriodLock): Promise<PeriodLockView> {
    const by = lock.changedById ? await this.prisma.user.findUnique({ where: { id: lock.changedById }, select: { name: true } }) : null;
    return { lockedThrough: lock.lockedThrough, changedAt: lock.changedAt, changedBy: by?.name ?? null };
  }
}
