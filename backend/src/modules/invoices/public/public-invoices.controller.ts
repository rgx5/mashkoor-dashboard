import { Controller, Get, Param, ParseUUIDPipe, Query, StreamableFile, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { z } from "zod";
import { Public } from "../../../core/auth/decorators";
import { RequireFeatures } from "../../../core/features/require-features";
import { AppError } from "../../../core/http/app-error";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { InvoiceLinkService } from "../domain/invoice-links.service";
import { InvoicePdfService } from "../domain/invoice-pdf.service";

const linkQuery = z.object({ e: z.coerce.number().int(), s: z.string().min(20).max(100) });

/** `GET /api/v1/public/invoices/:id/pdf?e=…&s=…` — the "Download invoice" link in emails. Valid only with a signature we made, and only until it expires. */
@ApiTags("public · invoices")
@Public()
@Controller("public/invoices")
@RequireFeatures("payments")
export class PublicInvoicesController {
  constructor(
    private readonly links: InvoiceLinkService,
    private readonly pdf: InvoicePdfService,
  ) {}

  @Get(":id/pdf")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async download(@Param("id", ParseUUIDPipe) id: string, @Query(new ZodPipe(linkQuery)) query: z.output<typeof linkQuery>, @Res({ passthrough: true }) res: Response) {
    // The same answer for a wrong signature, an expired link and a missing invoice: a link can't be used to find out which invoices exist.
    if (!this.links.verify(id, query.e, query.s)) throw AppError.notFound("Invoice");
    const file = await this.pdf.renderPublic(id).catch(() => null);
    if (!file) throw AppError.notFound("Invoice");
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.fileName}"`, "Cache-Control": "private, no-store" });
    return new StreamableFile(file.data);
  }
}
