import { createHmac, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { AppConfig } from "../../../core/config/app-config.service";

/**
 * Signed links to an invoice's PDF, for the "Download invoice" link in emails. The link carries its own proof (an HMAC of the invoice
 * and an expiry under a server secret), so nothing has to be stored, it can't be guessed or edited, and it stops working on its own.
 */
@Injectable()
export class InvoiceLinkService {
  constructor(private readonly config: AppConfig) {}

  private mac(invoiceId: string, expires: number) {
    return createHmac("sha256", this.config.get("TOKEN_PEPPER")).update(`invoice-pdf:${invoiceId}:${expires}`).digest("base64url");
  }

  pdfUrl(invoiceId: string, validDays = 90, now = Date.now()): string {
    const expires = Math.floor(now / 1000) + validDays * 86_400;
    return `${this.config.get("APP_URL").replace(/\/$/, "")}/api/v1/public/invoices/${invoiceId}/pdf?e=${expires}&s=${this.mac(invoiceId, expires)}`;
  }

  /** Credit notes get their own signature domain, so an invoice link can't open a credit note or the other way round. */
  private creditNoteMac(creditNoteId: string, expires: number) {
    return createHmac("sha256", this.config.get("TOKEN_PEPPER")).update(`credit-note-pdf:${creditNoteId}:${expires}`).digest("base64url");
  }

  creditNotePdfUrl(creditNoteId: string, validDays = 90, now = Date.now()): string {
    const expires = Math.floor(now / 1000) + validDays * 86_400;
    return `${this.config.get("APP_URL").replace(/\/$/, "")}/api/v1/public/credit-notes/${creditNoteId}/pdf?e=${expires}&s=${this.creditNoteMac(creditNoteId, expires)}`;
  }

  verifyCreditNote(creditNoteId: string, expires: number, signature: string, now = Date.now()): boolean {
    if (!Number.isInteger(expires) || expires * 1000 < now) return false;
    const expected = Buffer.from(this.creditNoteMac(creditNoteId, expires));
    const given = Buffer.from(signature ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  verify(invoiceId: string, expires: number, signature: string, now = Date.now()): boolean {
    if (!Number.isInteger(expires) || expires * 1000 < now) return false;
    const expected = Buffer.from(this.mac(invoiceId, expires));
    const given = Buffer.from(signature ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
