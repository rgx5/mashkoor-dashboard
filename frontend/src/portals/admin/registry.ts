import { portalSlices, type AppModule } from "@/core/modules/types";
import { administrationModule } from "@/modules/administration";
import { bookingsModule } from "@/modules/bookings";
import { automationsModule } from "@/modules/automations";
import { catalogModule } from "@/modules/catalog";
import { companyModule } from "@/modules/company";
import { contactsModule } from "@/modules/contacts";
import { customersModule } from "@/modules/customers";
import { enquiriesModule } from "@/modules/enquiries";
import { inventoryModule } from "@/modules/inventory";
import { itinerariesModule } from "@/modules/itineraries";
import { financeModule } from "@/modules/finance";
import { forexModule } from "@/modules/forex";
import { invoicesModule } from "@/modules/invoices";
import { leadsModule } from "@/modules/leads";
import { partnersModule } from "@/modules/partners";
import { paymentsModule } from "@/modules/payments";
import { currenciesModule } from "@/modules/currencies";
import { pricingModule } from "@/modules/pricing";
import { reportsModule } from "@/modules/reports";
import { tasksModule } from "@/modules/tasks";
import { securityModule } from "@/modules/security";
import { suppliersModule } from "@/modules/suppliers";
import { travellerDocsModule } from "@/modules/traveller-docs";
import { usersModule } from "@/modules/users";
import { visasModule } from "@/modules/visas";

/** Modules available in the Admin portal, in navigation order. Add new modules here as they are built. */
const modules: AppModule[] = [enquiriesModule, leadsModule, customersModule, contactsModule, itinerariesModule, tasksModule, inventoryModule, pricingModule, currenciesModule, bookingsModule, visasModule, paymentsModule, invoicesModule, financeModule, suppliersModule, forexModule, partnersModule, catalogModule, reportsModule, usersModule, securityModule, travellerDocsModule, administrationModule, companyModule, automationsModule];

const slices = portalSlices(modules, "admin");
export const adminNav = slices.flatMap((s) => s.nav ?? []);
export const adminRoutes = slices.flatMap((s) => s.routes);
