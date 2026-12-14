import { Injectable } from "@nestjs/common";
import { amountInWords, type CreditNoteDetail } from "@mashkoor/shared";
import type { RequestUser } from "../../../core/auth/request-user";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { CompanyService } from "../../company/company.service";
import { formatPdfDate, renderLineDocument, type LineDocument } from "../../itineraries/domain/line-document-pdf";
import { CreditNotesService } from "./credit-notes.service";

/** The credit note as a PDF, in the same layout as the invoice it credits: who it is for, the credited lines, the GST reversed, and the amount in words. */
@Injectable()
export class CreditNotePdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notes: CreditNotesService,
    private readonly company: CompanyService,
  ) {}

  async render(actor: RequestUser, id: string): Promise<{ fileName: string; data: Buffer }> {
    return this.build(await this.notes.get(actor, id));
  }

  /** For the signed link in an email, where the caller has already proved the link is genuine. */
  async renderPublic(id: string): Promise<{ fileName: string; data: Buffer }> {
    return this.build(await this.notes.detail(id));
  }

  private async build(note: CreditNoteDetail): Promise<{ fileName: string; data: Buffer }> {
    const [profile, customer, invoice] = await Promise.all([
      this.company.get(),
      this.prisma.customer.findUnique({ where: { id: note.customer.id }, select: { phone: true, email: true } }),
      this.prisma.invoice.findUnique({ where: { id: note.invoice.id }, select: { issueDate: true } }),
    ]);
    const gst = note.gst;
    const taxed = Boolean(gst && gst.summary.mode !== "NONE");
    const document: LineDocument = {
      kind: "INVOICE",
      heading: "CREDIT NOTE",
      refNo: note.refNo,
      headerNote: `Issued ${formatPdfDate(note.issueDate)}   ·   Against ${note.invoice.refNo}`,
      customerLabel: "Credited to",
      customer: { name: note.customer.fullName, phone: customer?.phone, email: customer?.email, details: [gst?.buyer.address, gst?.buyer.gstin ? `GSTIN ${gst.buyer.gstin}` : null].filter(Boolean) as string[] },
      facts: [
        ["Against invoice", note.invoice.refNo],
        ["Invoice date", invoice ? formatPdfDate(invoice.issueDate.toISOString()) : ""],
        ["Booking", note.booking.refNo],
        ...(taxed && gst?.placeOfSupply ? [["Place of supply", `${gst.placeOfSupply.name} (${gst.placeOfSupply.code})`] as [string, string]] : []),
      ],
      description: `Reason: ${note.reason}`,
      lines: note.lines.map((l) => ({ ...l, kind: "OTHER" as const, currency: "INR" })),
      adjustment: note.adjustment,
      total: note.total,
      gst: taxed ? gst!.summary : undefined,
      totalInWords: amountInWords(note.total),
      packageLabel: "Total credited",
      hidePaymentDetails: true,
      terms: null,
      footer: `${profile.name}  ·  ${note.refNo}  ·  Computer-generated, no signature needed`,
    };
    const data = await renderLineDocument(profile, document, true, `Credit note ${note.refNo}`);
    // Numbers like TVN/26-27/000001 hold slashes, which a file name can't.
    return { fileName: `${note.refNo.replace(/[\\/]/g, "-")}.pdf`, data };
  }
}
