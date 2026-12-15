import { FolderCheck } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

/** Traveller documents: the checklist lives on the booking page; this adds the page for editing the ready-made lists. */
export const travellerDocsModule: AppModule = {
  id: "traveller-docs",
  admin: {
    nav: [{ label: "Document lists", to: "document-lists", icon: FolderCheck, can: ["manage", "Setting"], feature: "administration", group: "Administration" }],
    routes: [{ path: "document-lists", lazy: async () => ({ Component: (await import("./admin/DocumentListsPage")).DocumentListsPage }) }],
  },
};
