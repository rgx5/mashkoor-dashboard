import { Truck } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

export { SupplierPicker, type ChosenSupplier } from "./SupplierPicker";

/** Who trips are bought from. */
export const suppliersModule: AppModule = {
  id: "suppliers",
  admin: {
    nav: [{ label: "Suppliers", to: "suppliers", icon: Truck, can: ["read", "Supplier"], feature: "suppliers", group: "Accounts" }],
    routes: [{ path: "suppliers", lazy: async () => ({ Component: (await import("./admin/SuppliersPage")).SuppliersPage }) }],
  },
};
