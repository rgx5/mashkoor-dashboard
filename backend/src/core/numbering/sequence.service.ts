import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { financialYear, istYmd } from "@mashkoor/shared";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Reference number formats (PROJECT_PLAN §7.2). `yearly` sequences restart every January.
 * `code` formats start with the install's reference prefix from the company profile (TV + C → TVC); `prefix` formats are fixed.
 */
const FORMATS = {
  customer: { code: "C", yearly: false, pad: 6 },
  lead: { code: "L", yearly: true, pad: 6 },
  package: { prefix: "PKG", yearly: false, pad: 4 },
  // Quotations are numbered QT-1, QT-2, QT-3… with no padding and no yearly restart.
  itinerary: { prefix: "QT", yearly: false, pad: 0 },
  booking: { code: "B", yearly: true, pad: 6 },
  partner: { code: "P", yearly: false, pad: 4 },
  receipt: { code: "R", yearly: true, pad: 6 },
  enquiry: { code: "E", yearly: true, pad: 6 },
  // Tax invoices follow the April–March financial year and stay within the 16 characters GST allows: TVV/26-27/000001.
  invoice: { code: "V", fy: true },
  // Credit notes run their own series, also by financial year: TVN/26-27/000001.
  creditNote: { code: "N", fy: true },
  finance: { code: "F", yearly: true, pad: 6 },
  forex: { code: "X", yearly: true, pad: 6 },
  supplier: { code: "S", yearly: false, pad: 4 },
} as const;

export type SequenceKey = keyof typeof FORMATS;

/** Every Mashkoor reference number starts with this (MK + C → MKC-000001). */
const REF_PREFIX = "MK";

/** GST caps an invoice number at 16 characters, so the serial gets whatever room the prefix leaves. */
const GST_NUMBER_LENGTH = 16;

/** `TVV/26-27/000001`: the prefix, the financial year of `ymd`, then the serial, padded to fill the 16 characters. */
export function formatFyNumber(prefix: string, fyLabel: string, serial: number): string {
  const pad = Math.max(1, GST_NUMBER_LENGTH - prefix.length - fyLabel.length - 2);
  return `${prefix}/${fyLabel}/${String(serial).padStart(pad, "0")}`;
}

@Injectable()
export class SequenceService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns the next reference number, e.g. `TVL-26-000418`.
   * Uses a single atomic upsert, so concurrent requests never get the same number.
   * Pass the transaction client to keep numbering inside the caller's transaction. `at` is only for tests.
   */
  async next(key: SequenceKey, tx: Prisma.TransactionClient = this.prisma, at: Date = new Date()): Promise<string> {
    const format = FORMATS[key];
    const prefix = "code" in format ? `${REF_PREFIX}${format.code}` : format.prefix;
    if ("fy" in format) {
      // Its own sequence row, keyed by the year the financial year starts, so it never shares a counter with the old calendar-year numbers.
      const fy = financialYear(istYmd(at));
      const serial = await this.bump(`${key}-fy`, fy.startYear, tx);
      return formatFyNumber(prefix, fy.label, serial);
    }
    const year = format.yearly ? Number(istYmd(at).slice(0, 4)) : 0;
    const number = String(await this.bump(key, year, tx)).padStart(format.pad, "0");
    return format.yearly ? `${prefix}-${String(year).slice(2)}-${number}` : `${prefix}-${number}`;
  }

  private async bump(key: string, year: number, tx: Prisma.TransactionClient): Promise<number> {
    const rows = await tx.$queryRaw<{ current: number }[]>`
      INSERT INTO "NumberSequence" ("key", "year", "current") VALUES (${key}, ${year}, 1)
      ON CONFLICT ("key", "year") DO UPDATE SET "current" = "NumberSequence"."current" + 1
      RETURNING "current"`;
    return rows[0]!.current;
  }
}
