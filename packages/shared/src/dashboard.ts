import type { BookingStatus, LeadStage, Role } from "./constants";
import type { LostReason } from "./crm";

/** Numbers behind the Admin home page. Fields the caller can't see are null (e.g. revenue for sales agents). */
export interface AdminDashboardSummary {
  /** Who is looking, so the page can lead with what that role works on. */
  role: Role;
  leads: {
    newToday: number;
    overdueFollowUps: number;
    byStage: Partial<Record<LeadStage, number>>;
    unassigned: number;
  };
  bookings: {
    byStatus: Partial<Record<BookingStatus, number>>;
    awaitingApproval: number;
    /** Sum of sell prices of bookings created this month that are confirmed or completed. */
    revenueThisMonth: number | null;
    marginThisMonth: number | null;
  };
  tasks: { dueToday: number; overdue: number };
  payments: { pendingVerification: number } | null;
  partners: { pendingApplications: number; lowWallets: number } | null;
  /** Customer money position. Null unless the caller can manage bookings. */
  receivables: { pendingFromCustomers: { amount: number; bookings: number }; advanceFromCustomers: number; collectedThisMonth: number } | null;
  /** Invoices past their due date with money still owing. Null unless the caller can read invoices. */
  overdueInvoices: { count: number; amount: number } | null;
  /** Bookings departing within 14 days that still have a balance due. */
  departuresSoon: { id: string; refNo: string; customerName: string; travelFrom: string; balanceDue: number }[];
  lowInventory: { flightsDepartingSoon: { id: string; label: string; available: number; departureAt: string }[] };
  /** Trips leaving in the next 14 days (anyone who can read bookings). */
  upcomingTrips: { id: string; refNo: string; customerName: string; travelFrom: string; status: BookingStatus; documents: number }[];
  /** Visa / documentation work. Null unless the caller can attach documents. */
  documents: {
    /** Confirmed trips leaving within 30 days that have no document attached yet. */
    tripsWithoutDocuments: { id: string; refNo: string; customerName: string; travelFrom: string }[];
    /** Travellers whose passport is invalid or expires within 6 months of departure (trips within 60 days). */
    passportIssues: { bookingId: string; refNo: string; travelerName: string; passportExpiry: string | null; travelFrom: string }[];
  } | null;
  /** Sales health for the current month. Null unless the caller can read leads. */
  crm: CrmSummary | null;
  /** Catalog status, only for staff who have no leads or bookings to work on (content editors). */
  content: { publishedPackages: number; draftPackages: number; publishedDestinations: number; draftDestinations: number; reviewsToApprove: number; openDepartures: number } | null;
}

/**
 * A lead's value is its latest quotation total, else the amount quoted verbally, else the top of the customer's budget.
 * A lead counts as won or lost this month by when it entered that stage.
 */
export interface CrmSummary {
  newLeadsThisMonth: number;
  /** Up to the same point in last month, so the two are comparable. */
  newLeadsLastMonth: number;
  openLeads: number;
  hotLeads: number;
  pipelineValue: number;
  /** Open leads with a follow-up later today. Ones already past are counted as overdue instead. */
  followUpsDueToday: number;
  quotationsAwaiting: { count: number; value: number };
  won: { count: number; value: number };
  lostThisMonth: number;
  /** Won as a percentage of leads closed this month. Null when none have closed. */
  conversionRate: number | null;
  /** Null unless the caller can read customers. */
  customers: { total: number; newThisMonth: number } | null;
  lostReasons: { reason: LostReason; count: number }[];
  /** Per lead owner. Empty unless the caller can assign leads. */
  team: { ownerId: string; name: string; openLeads: number; pipelineValue: number; won: number; wonValue: number }[];
}

export interface B2BDashboardSummary {
  openBookings: number;
  bookingsAwaitingApproval: number;
  enquiries: number;
  customers: number;
  balance: number;
  available: number;
}

export interface B2CDashboardSummary {
  upcomingTrip: { id: string; refNo: string; destination: string | null; travelFrom: string | null } | null;
  totalDue: number;
  activeTrips: number;
  openRequests: number;
}
