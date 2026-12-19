import { Controller, Get, Header, Headers, HttpCode, Post, Query, Req, type RawBodyRequest } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { Public } from "../../../core/auth/decorators";
import { MetaLeadsService } from "../domain/meta-leads.service";

/** `/api/v1/public/meta/webhook` — the callback URL to register in the Meta app, for WhatsApp messages and lead ads. */
@ApiTags("public · meta")
@Public()
@Controller("public/meta/webhook")
export class PublicMetaWebhookController {
  constructor(private readonly meta: MetaLeadsService) {}

  @Get()
  @Header("Content-Type", "text/plain")
  verify(@Query("hub.mode") mode?: string, @Query("hub.verify_token") token?: string, @Query("hub.challenge") challenge?: string) {
    return this.meta.verifySubscription(mode, token, challenge);
  }

  @Post()
  @HttpCode(200)
  // Every delivery comes from Meta's servers and is signature-checked, so the ceiling is high.
  @Throttle({ default: { limit: 3000, ttl: 60_000 } })
  receive(@Req() req: RawBodyRequest<Request>, @Headers("x-hub-signature-256") signature?: string) {
    return this.meta.handle(req.rawBody, signature);
  }
}
