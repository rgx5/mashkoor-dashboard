import { MonitorSmartphone } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

/** Where each person is signed in, with remote sign-out. Every staff member reaches their own list; the team table is for whoever may change staff accounts. */
export const securityModule: AppModule = {
  id: "security",
  admin: {
    nav: [{ label: "Sign-in sessions", to: "security", icon: MonitorSmartphone, can: ["update", "User"], feature: "users", group: "Administration" }],
    routes: [{ path: "security", lazy: async () => ({ Component: (await import("./admin/SecurityPage")).SecurityPage }) }],
  },
};
