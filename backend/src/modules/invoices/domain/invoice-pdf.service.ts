import { Injectable } from "@nestjs/common";
import { amountInWords, INVOICE_PAYMENT_STATE_LABELS, PAYMENT_METHOD_LABELS, PRODUCT_TYPE_LABELS, type InvoiceDetail } from "@mashkoor/shared";
import type { RequestUser } from "../../../core/auth/request-user";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { CompanyService } from "../../company/company.service";
import { formatPdfDate, renderLineDocument, type LineDocument } from "../../itineraries/domain/line-document-pdf";
import { InvoicesService } from "./invoices.service";

/**
 * The invoice as a PDF, in the same minimal layout as the quotation: the customer, the priced items (with or without a
 * breakup), totals with what has been paid and what is still due, the payments received, bank and UPI details and the terms.
 */
@Injectable()
export class InvoicePdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly company: CompanyService,
  ) {}

  async render(actor: RequestUser, id: string, breakup = true): Promise<{ fileName: string; data: Buffer }> {
    return this.build(await this.invoices.get(actor, id), breakup);
  }

  /** For the signed link in an email: the caller has already proved the link is genuine, so there is no signed-in user to check. */
  async renderPublic(id: string): Promise<{ fileName: string; data: Buffer }> {
    return this.build(await this.invoices.detail(id), true);
  }

  private async build(inv: InvoiceDetail, breakup: boolean): Promise<{ fileName: string; data: Buffer }> {
    const [profile, customer] = await Promise.all([this.company.get(), this.prisma.customer.findUnique({ where: { id: inv.customer.id }, select: { phone: true, email: true } })]);

    // A seller with a GSTIN issues a tax invoice: the buyer's GSTIN and address, the place of supply and the tax split are printed.
    const gst = inv.gst;
    const taxInvoice = Boolean(gst && gst.summary.mode !== "NONE");
    const document: LineDocument = {
      kind: "INVOICE",
      heading: taxInvoice ? "TAX INVOICE" : undefined,
      refNo: inv.refNo,
      headerNote: `Issued ${formatPdfDate(inv.issueDate)}${inv.dueDate ? `   ·   Due ${formatPdfDate(inv.dueDate)}` : ""}`,
      customerLabel: "Billed to",
      customer: { name: inv.customer.fullName, phone: customer?.phone, email: customer?.email, details: [gst?.buyer.address, gst?.buyer.gstin ? `GSTIN ${gst.buyer.gstin}` : null].filter(Boolean) as string[] },
      facts: [
        ["Booking", inv.booking.refNo],
        ["Product", PRODUCT_TYPE_LABELS[inv.productType]],
        ["Status", INVOICE_PAYMENT_STATE_LABELS[inv.state]],
        ...(taxInvoice && gst?.placeOfSupply ? [["Place of supply", `${gst.placeOfSupply.name} (${gst.placeOfSupply.code})`] as [string, string]] : []),
      ],
      subject: inv.subject,
      lines: inv.lines,
      adjustment: inv.adjustment,
      total: inv.total,
      gst: taxInvoice ? gst!.summary : undefined,
      totalInWords: taxInvoice ? amountInWords(inv.total) : undefined,
      packageLabel: "Total",
      afterTotal: [
        { label: "Paid", value: inv.paid },
        { label: "Balance due", value: inv.balance, big: true },
      ],
      payments: inv.payments
        .filter((p) => p.status !== "REJECTED")
        .map((p) => ({
          date: formatPdfDate(p.createdAt),
          details: `${p.receiptNo}  ·  ${PAYMENT_METHOD_LABELS[p.method]}${p.reference ? `  ·  ${p.reference}` : ""}${p.status === "PENDING" ? "  ·  awaiting verification" : ""}`,
          amount: p.amount,
          refund: p.direction === "REFUND",
        })),
      notes: inv.notes,
      terms: inv.terms,
      footer: `${profile.name}  ·  ${inv.refNo}  ·  Computer-generated, no signature needed`,
    };
    const data = await renderLineDocument(profile, document, breakup, `Invoice ${inv.refNo}`);
    // Numbers like TVV/26-27/000001 hold slashes, which a file name can't.
    return { fileName: `${inv.refNo.replace(/[\\/]/g, "-")}${breakup ? "" : "-total-only"}.pdf`, data };
  }
}
