/**
 * Who sees what on a device (S5). The copy a PC keeps (/sync/pull) follows the same switches as the screens online:
 * a table reaches the device only for a user who may open it on the server. One rule for the server (what it sends)
 * and the app (what it wipes when a user with fewer switches logs in, and when to download again).
 */
import { can, type Action, type PermissionHolder } from "./permissions";

/** The tables /sync/pull sends, in its order. paymentMethods and plateTypes are always whole and are not listed. */
export const PULL_TABLES = [
  "users", "technicians", "settings", "customers", "vehicles", "odometerReadings", "items", "itemVariants", "stockLevels",
  "servicePackages", "packageLines", "workOrders", "docLines", "intakeMarks", "estimateApprovals", "statements", "payments",
] as const;
export type PullTable = (typeof PULL_TABLES)[number];

/** Customers and their cars: the customers screen, or receiving a car (lookup, intake) and the job that shows them. */
const CARS: PullTable[] = ["customers", "vehicles", "odometerReadings"];
/** The jobs: GET /work-orders and /work-orders/:id need workOrder.edit. */
const JOBS: PullTable[] = ["workOrders", "docLines", "intakeMarks", "estimateApprovals"];
/** Items, their stock and the service packages: item.view (GET /items, /catalog, /packages). */
const ITEMS: PullTable[] = ["items", "itemVariants", "stockLevels", "servicePackages", "packageLines"];
/** Saved bills: shown on the job and in the car file, so they follow those two. Amounts follow the price switches separately. */
const BILLS: PullTable[] = ["statements", "payments"];

/**
 * The tables this user's device may keep, plus two field scopes:
 *  - "customers.internalNotes": the customer's internal note (shown online on the customer and on the job),
 *  - "users.full": whole user rows (usernames, switches, owners); everyone else gets names only, as GET /users gives them.
 */
export function pullScope(who: PermissionHolder | undefined | null): string[] {
  const customersScreen = can(who, "customer.manage"), jobs = can(who, "workOrder.edit");
  const cars = customersScreen || jobs || can(who, "workOrder.create");
  const out: string[] = PULL_TABLES.filter((t) =>
    CARS.includes(t) ? cars : JOBS.includes(t) ? jobs : ITEMS.includes(t) ? can(who, "item.view") : BILLS.includes(t) ? jobs || customersScreen : true);
  if (customersScreen || jobs) out.push("customers.internalNotes");
  if (can(who, "settings.manage")) out.push("users.full");
  return out;
}

/**
 * Who may list and open saved bills (GET /statements, /statements/:id): the screens that link to them. The job and the
 * customers screen show a car's bill, billing and direct sale make one, the reports list them, and whoever may edit,
 * cancel or return against a saved bill must open it first. The device copy (BILLS above) stays with the job and the
 * customers screen only: a smaller copy than the screens is not a leak.
 */
export const BILL_READERS: readonly Action[] = ["workOrder.edit", "customer.manage", "statement.create", "report.view", "statement.editSaved", "statement.cancel", "salesReturn.manage"];
export const seesBills = (who: PermissionHolder | undefined | null) => BILL_READERS.some((a) => can(who, a));

/** The user-row fields every user's device keeps (what GET /users gives a non-manager, plus what the copy needs to merge). */
export const USER_PUBLIC_FIELDS = ["id", "displayName", "role", "title", "active", "archivedAt", "createdAt", "updatedAt", "serverSeq"] as const;

type Job = { estimatePt?: number | null; approvals?: { oldPt?: number | null; newPt?: number | null }[]; lines?: { unitPricePt?: number | null }[] };
/** A job with every amount gone (estimate, approved estimates, line prices), as the server answers a user who may not see them. */
export function jobWithoutPrices<T extends Job>(wo: T): T & { pricesHidden: true } {
  return {
    ...wo, estimatePt: null, pricesHidden: true,
    ...(wo.approvals ? { approvals: wo.approvals.map((a) => ({ ...a, oldPt: null, newPt: null })) } : {}),
    ...(wo.lines ? { lines: wo.lines.map((l) => ({ ...l, unitPricePt: null })) } : {}),
  };
}
