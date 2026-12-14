import { Workflow } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

/** Administration → Automations: switches, options, previews and run history. The same history, read only, is on Automation activity. */
export const automationsModule: AppModule = {
  id: "automations",
  admin: {
    nav: [
      { label: "Automations", to: "automations", icon: Workflow, can: ["manage", "System"], group: "Administration" },
    ],
    routes: [
      { path: "automations", lazy: async () => ({ Component: (await import("./AutomationsPage")).AutomationsPage }) },
      { path: "automation-activity", lazy: async () => ({ Component: (await import("./AutomationActivityPage")).AutomationActivityPage }) },
    ],
  },
};
