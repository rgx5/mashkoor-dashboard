import { z } from "zod";
import { passwordSchema } from "./auth";

/** Creates the first Super Admin on a brand-new install. Only accepted while no staff account exists. */
export const setupAdminSchema = z.object({
  /** The server's SETUP_TOKEN, when one is configured. */
  setupToken: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => v || undefined),
  name: z.string().trim().min(2, "Enter your name").max(120),
  email: z.email("Enter a valid email address").transform((v) => v.toLowerCase().trim()),
  password: passwordSchema,
});
export type SetupAdminInput = z.input<typeof setupAdminSchema>;

export interface SetupStatus {
  /** True until the first staff account exists. */
  needsSetup: boolean;
  /** The server wants a setup code (SETUP_TOKEN). */
  tokenRequired: boolean;
  /** False on a production server that has no SETUP_TOKEN: first-run setup is switched off there. */
  available: boolean;
}

export interface SetupChecklistItem {
  id: string;
  label: string;
  hint: string;
  done: boolean;
  /** Where in the dashboard to do it. */
  href: string;
}

/** The "Getting started" card on the admin dashboard. */
export interface SetupChecklist {
  items: SetupChecklistItem[];
  /** Every item is done. */
  complete: boolean;
  /** A Super Admin chose to hide the card. */
  dismissed: boolean;
}
