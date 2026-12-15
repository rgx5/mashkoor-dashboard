import { Stamp } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

export { VisaCaseDialog } from "./VisaCaseDialog";
export { useVisaCases, useCreateVisaCase, useUpdateVisaCase } from "./api";

/** Visa and document tracking. */
export const visasModule: AppModule = {
  id: "visas",
  admin: {
    nav: [{ label: "Visas", to: "visas", icon: Stamp, can: ["read", "VisaCase"], feature: "visas", group: "Operations" }],
    routes: [{ path: "visas", lazy: async () => ({ Component: (await import("./admin/VisasPage")).VisasPage }) }],
  },
};
