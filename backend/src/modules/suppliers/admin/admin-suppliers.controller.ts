import { Body, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { supplierInputSchema, supplierListQuerySchema, supplierMatchSchema, supplierUpdateSchema, type SupplierData, type SupplierListQuery, type SupplierMatchData, type SupplierUpdateData } from "@mashkoor/shared";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { CheckAbility, CheckAllAbilities } from "../../../core/rbac/policies.guard";
import { SuppliersService } from "../domain/suppliers.service";

/**
 * `/api/v1/admin/suppliers` — who trips are bought from. Staff only. Matching typed names reads money from the accounts,
 * so it needs both: changing suppliers and seeing accounts entries.
 */
@PortalController("admin", "suppliers")
export class AdminSuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @CheckAbility("read", "Supplier")
  list(@Query(new ZodPipe(supplierListQuerySchema)) query: SupplierListQuery) {
    return this.suppliers.list(query);
  }

  @Get("unmatched")
  @CheckAllAbilities(["update", "Supplier"], ["read", "FinanceEntry"])
  unmatched() {
    return this.suppliers.unmatched();
  }

  @Post("link")
  @HttpCode(200)
  @CheckAllAbilities(["update", "Supplier"], ["read", "FinanceEntry"])
  link(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(supplierMatchSchema)) body: SupplierMatchData) {
    return this.suppliers.link(actor, body);
  }

  @Post("unlink")
  @HttpCode(200)
  @CheckAllAbilities(["update", "Supplier"], ["read", "FinanceEntry"])
  unlink(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(supplierMatchSchema)) body: SupplierMatchData) {
    return this.suppliers.unlink(actor, body);
  }

  @Get(":id")
  @CheckAbility("read", "Supplier")
  get(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.suppliers.get(actor, id);
  }

  @Post()
  @CheckAbility("create", "Supplier")
  create(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(supplierInputSchema)) body: SupplierData) {
    return this.suppliers.create(actor, body);
  }

  @Patch(":id")
  @CheckAbility("update", "Supplier")
  update(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(supplierUpdateSchema)) body: SupplierUpdateData) {
    return this.suppliers.update(actor, id, body);
  }

  @Post(":id/archive")
  @HttpCode(200)
  @CheckAbility("delete", "Supplier")
  archive(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.suppliers.setArchived(actor, id, true);
  }

  @Post(":id/restore")
  @HttpCode(200)
  @CheckAbility("delete", "Supplier")
  restore(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.suppliers.setArchived(actor, id, false);
  }
}
