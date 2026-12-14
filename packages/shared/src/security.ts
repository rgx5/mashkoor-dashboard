import type { Role, UserStatus } from "./constants";

/** One place a person is signed in. */
export interface SessionRow {
  id: string;
  /** "Desktop · Chrome", from the browser's own description. */
  device: string | null;
  signedInAt: string;
  lastActiveAt: string;
  current: boolean;
}

export interface MySecurity {
  sessions: SessionRow[];
}

export interface StaffSecurityRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: UserStatus;
  sessions: number;
  lastLoginAt: string | null;
}

export interface SecurityOverview {
  staff: StaffSecurityRow[];
}
