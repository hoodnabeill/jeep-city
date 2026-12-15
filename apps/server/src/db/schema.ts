/**
 * Database schema (PLAN §4). Money columns end in `Pt` (piasters), quantities in `Milli` (thousandths).
 * Synced rows carry: client-generated UUIDv7 `id`, `server_seq` (global change counter for pull, bumped on
 * every insert/update by trigger), `created_by`, `device_id`. Nothing is hard-deleted: `archived_at` instead.
 * Ledgers (stock_movements, cash_movements, customer_ledger, supplier_ledger, payments, audit_log) are append-only.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, bigint, boolean, index, integer, jsonb, pgEnum, pgSequence, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

export const changeSeq = pgSequence("change_seq");

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const money = (name: string) => bigint(name, { mode: "number" });
const base = () => ({
  id: uuid("id").primaryKey(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  createdBy: uuid("created_by"),
  deviceId: text("device_id"),
  serverSeq: bigint("server_seq", { mode: "number" }).notNull().default(sql`nextval('change_seq')`),
});
const archived = () => ({ archivedAt: ts("archived_at") });

export const roleEnum = pgEnum("role", ["admin", "engineer"]);
export const itemTypeEnum = pgEnum("item_type", ["part", "oil", "material", "labor", "paint"]);
export const gradeEnum = pgEnum("grade", ["original", "copy", "used"]);
export const categoryEnum = pgEnum("line_category", ["labor", "part", "oil", "material", "paint", "service"]);
export const woTypeEnum = pgEnum("wo_type", ["repair", "inquiry", "condition"]);
export const woStatusEnum = pgEnum("wo_status", ["open", "ready", "delivered", "closed", "cancelled"]);
export const stKindEnum = pgEnum("statement_kind", ["statement", "direct_sale", "byte"]);
export const stStatusEnum = pgEnum("statement_status", ["final", "cancelled"]);
export const moveKindEnum = pgEnum("movement_kind", [
  "opening", "purchase_in", "purchase_return", "issue_out", "issue_return", "sale_out", "sales_return", "adjustment", "count", "statement_edit", "statement_cancel",
]);
export const payKindEnum = pgEnum("payment_kind", ["statement", "debt_settlement", "refund"]);
/** A condition check: good (سليم) · note (ملاحظة, information only) · attention (يحتاج متابعة) · watch (يلزم التغيير) · urgent (عاجل) ·
 * unchecked (not looked at yet; a new report starts there). */
export const checkEnum = pgEnum("check_status", ["good", "note", "attention", "watch", "urgent", "unchecked"]);

export const users = pgTable("users", {
  ...base(), ...archived(),
  username: text("username").notNull(),
  displayName: text("display_name").notNull(),
  role: roleEnum("role").notNull(),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  /** The user's own switches; null = the role's defaults (packages/core permissions.ts). */
  permissions: jsonb("permissions").$type<string[]>(),
  /** One of the shop's owners: every permission, and nobody else can change the account. Set only by src/tools/set-owners.ts. */
  isOwner: boolean("is_owner").notNull().default(false),
  /** Next login goes to the change-password page first; set for every account by migration 0013 and by any password an admin types. */
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  /** How many of a car's newest saved statements show their prices to this user; null = all (phase L). Owners see all. */
  priceHistoryLimit: integer("price_history_limit"),
  /** What shows under the name (e.g. «مطوّر برمجيات»); null = the role's word (مالك / إدارة / مهندس). Changes nothing else. */
  title: text("title"),
  /** The InstaPay number customers send to; set = this person receives InstaPay for the shop (picked on a payment). */
  instapayNumber: text("instapay_number"),
}, (t) => [uniqueIndex("users_username_uq").on(t.username)]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  deviceId: text("device_id"),
  familyId: uuid("family_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  /** Why the row stopped: rotated (a refresh replaced it), logout, remote (ended from the logins screen), password. */
  revokedReason: text("revoked_reason"),
  /** Where the row was issued from: the client address and its browser or app signature (the logins screen). */
  ip: text("ip"),
  userAgent: text("user_agent"),
  /** What the app says it is (x-client): windows | android | ios | web. Older apps send nothing; the screen reads the user agent. */
  client: text("client"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("sessions_token_uq").on(t.tokenHash), index("sessions_family_ix").on(t.familyId), index("sessions_user_ix").on(t.userId)]);

export const devices = pgTable("devices", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  lastSeenAt: ts("last_seen_at"),
});

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
  serverSeq: bigint("server_seq", { mode: "number" }).notNull().default(sql`nextval('change_seq')`),
});

export const technicians = pgTable("technicians", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  phone: text("phone"),
  active: boolean("active").notNull().default(true),
});

export const files = pgTable("files", {
  ...base(),
  sha256: text("sha256").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  path: text("path").notNull(),
});

export const customers = pgTable("customers", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  nameKey: text("name_key").notNull(),
  mobile: text("mobile"),
  officePhone: text("office_phone"),
  homePhone: text("home_phone"),
  whatsapp: text("whatsapp"),
  governorate: text("governorate"),
  address: text("address"),
  occupation: text("occupation"),
  notes: text("notes"),
  internalNotes: text("internal_notes"),
  openingBalancePt: money("opening_balance_pt").notNull().default(0),
}, (t) => [index("customers_name_key_ix").on(t.nameKey), index("customers_mobile_ix").on(t.mobile)]);

/** Egyptian plate types (D-69): editable in Settings. A null bar color means the style is not confirmed yet. */
export const plateTypes = pgTable("plate_types", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  barColor: text("bar_color"),
  textColor: text("text_color").notNull().default("#0B0B0B"),
  digitsOnly: boolean("digits_only").notNull().default(false),
  small: boolean("small").notNull().default(false),
  toConfirm: boolean("to_confirm").notNull().default(false),
  sort: integer("sort").notNull(),
  active: boolean("active").notNull().default(true),
});

export const vehicles = pgTable("vehicles", {
  ...base(), ...archived(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  plateType: text("plate_type").notNull().default("private").references(() => plateTypes.id),
  plateLetters: text("plate_letters"),
  plateDigits: text("plate_digits"),
  plateKey: text("plate_key"),
  chassis: text("chassis"),
  licenseNo: text("license_no"),
  make: text("make"),
  model: text("model"),
  variant: text("variant"),
  year: integer("year"),
  engineSize: text("engine_size"),
  engineNo: text("engine_no"),
  modelNo: text("model_no"),
  color: text("color"),
  warrantyEnd: text("warranty_end"),
  notes: text("notes"),
}, (t) => [index("vehicles_plate_ix").on(t.plateKey), index("vehicles_chassis_ix").on(t.chassis), index("vehicles_customer_ix").on(t.customerId)]);

export const odometerReadings = pgTable("odometer_readings", {
  ...base(),
  vehicleId: uuid("vehicle_id").notNull().references(() => vehicles.id),
  km: integer("km").notNull(),
  readAt: ts("read_at").notNull(),
  workOrderId: uuid("work_order_id"),
  overrideReason: text("override_reason"),
}, (t) => [index("odometer_vehicle_ix").on(t.vehicleId)]);

export const warehouses = pgTable("warehouses", { ...base(), name: text("name").notNull() });

export const itemCategories = pgTable("item_categories", { ...base(), ...archived(), name: text("name").notNull() });

export const items = pgTable("items", {
  ...base(), ...archived(),
  code: text("code").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en"),
  nameKey: text("name_key").notNull(),
  type: itemTypeEnum("type").notNull(),
  categoryId: uuid("category_id").references(() => itemCategories.id),
  unit: text("unit").notNull(),
  location: text("location"),
  notes: text("notes"),
  photoFileId: uuid("photo_file_id"),
  /** labor and services (welding) are not stock-tracked */
  trackStock: boolean("track_stock").notNull().default(true),
  active: boolean("active").notNull().default(true),
  /** labor shown as its own «خدمات» total (washing), not under مصنعيات */
  isService: boolean("is_service").notNull().default(false),
}, (t) => [uniqueIndex("items_code_uq").on(t.code), index("items_name_key_ix").on(t.nameKey)]);

export const itemVariants = pgTable("item_variants", {
  ...base(), ...archived(),
  itemId: uuid("item_id").notNull().references(() => items.id),
  grade: gradeEnum("grade"),
  sellPricePt: money("sell_price_pt").notNull(),
  barcode: text("barcode"),
  minQtyMilli: bigint("min_qty_milli", { mode: "number" }).notNull().default(0),
  active: boolean("active").notNull().default(true),
}, (t) => [uniqueIndex("variants_barcode_uq").on(t.barcode), index("variants_item_ix").on(t.itemId)]);

/** Cached on-hand and weighted average cost, updated in the same transaction as each movement. */
export const stockLevels = pgTable("stock_levels", {
  variantId: uuid("variant_id").notNull().references(() => itemVariants.id),
  warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull().default(0),
  avgCostPt: money("avg_cost_pt").notNull().default(0),
  serverSeq: bigint("server_seq", { mode: "number" }).notNull().default(sql`nextval('change_seq')`),
}, (t) => [primaryKey({ columns: [t.variantId, t.warehouseId] })]);

export const stockMovements = pgTable("stock_movements", {
  ...base(),
  variantId: uuid("variant_id").notNull().references(() => itemVariants.id),
  warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
  kind: moveKindEnum("kind").notNull(),
  unitCostPt: money("unit_cost_pt").notNull(),
  refType: text("ref_type"),
  refId: uuid("ref_id"),
  reason: text("reason"),
}, (t) => [index("moves_variant_ix").on(t.variantId), index("moves_ref_ix").on(t.refType, t.refId)]);

export const stockCounts = pgTable("stock_counts", {
  ...base(),
  status: text("status").notNull().default("open"),
  approvedBy: uuid("approved_by"),
  approvedAt: ts("approved_at"),
  note: text("note"),
  /** free | all | category | location; scope_value holds the category id or the location name */
  scope: text("scope").notNull().default("free"),
  scopeValue: text("scope_value"),
});
export const stockCountLines = pgTable("stock_count_lines", {
  ...base(),
  countId: uuid("count_id").notNull().references(() => stockCounts.id),
  variantId: uuid("variant_id").notNull().references(() => itemVariants.id),
  systemQtyMilli: bigint("system_qty_milli", { mode: "number" }).notNull(),
  countedQtyMilli: bigint("counted_qty_milli", { mode: "number" }).notNull(),
}, (t) => [uniqueIndex("count_lines_variant_uq").on(t.countId, t.variantId)]);

export const servicePackages = pgTable("service_packages", { ...base(), ...archived(), name: text("name").notNull() });
export const packageLines = pgTable("package_lines", {
  ...base(),
  packageId: uuid("package_id").notNull().references(() => servicePackages.id),
  variantId: uuid("variant_id").notNull().references(() => itemVariants.id),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
});

export const workOrders = pgTable("work_orders", {
  ...base(), ...archived(),
  number: bigint("number", { mode: "number" }),
  type: woTypeEnum("type").notNull().default("repair"),
  status: woStatusEnum("status").notNull().default("open"),
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  representative: text("representative"),
  receptionUserId: uuid("reception_user_id").references(() => users.id),
  enteredAt: ts("entered_at").notNull(),
  expectedAt: ts("expected_at"),
  odometerIn: integer("odometer_in"),
  comeback: boolean("comeback").notNull().default(false),
  faultType: text("fault_type"),
  repairType: text("repair_type"),
  booking: text("booking"),
  insuranceCompany: text("insurance_company"),
  complaint: text("complaint"),
  engineerNotes: text("engineer_notes"),
  customerNotes: text("customer_notes"),
  internalNotes: text("internal_notes"),
  fuelLevel: integer("fuel_level"),
  belongings: jsonb("belongings").$type<string[]>(),
  estimatePt: money("estimate_pt"),
  signatureFileId: uuid("signature_file_id"),
  warehouseId: uuid("warehouse_id").references(() => warehouses.id),
}, (t) => [uniqueIndex("wo_number_uq").on(t.number), index("wo_vehicle_ix").on(t.vehicleId), index("wo_status_ix").on(t.status), index("wo_customer_ix").on(t.customerId)]);

export const workOrderTechnicians = pgTable("work_order_technicians", {
  workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id),
  technicianId: uuid("technician_id").notNull().references(() => technicians.id),
}, (t) => [primaryKey({ columns: [t.workOrderId, t.technicianId] })]);

/** Photos of the car taken on the phone (intake, damage, parts). The image is a file; this links it to the work order. */
export const workOrderPhotos = pgTable("work_order_photos", {
  ...base(),
  workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id),
  fileId: uuid("file_id").notNull().references(() => files.id),
  note: text("note"),
}, (t) => [index("wo_photos_wo_ix").on(t.workOrderId)]);

export const intakeMarks = pgTable("intake_marks", {
  ...base(),
  workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id),
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  view: text("view").notNull().default("top"),
  x: integer("x_permille").notNull(),
  y: integer("y_permille").notNull(),
  kind: text("kind").notNull(),
  note: text("note"),
  photoFileId: uuid("photo_file_id"),
});

export const estimateApprovals = pgTable("estimate_approvals", {
  ...base(),
  workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id),
  oldPt: money("old_pt"),
  newPt: money("new_pt").notNull(),
  approvedByName: text("approved_by_name").notNull(),
  method: text("method").notNull(),
  approvedAt: ts("approved_at").notNull(),
});

export const conditionReports = pgTable("condition_reports", {
  ...base(),
  workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id),
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  /** the engineer's diagnosis in his own words */
  summary: text("summary"),
});
export const conditionItems = pgTable("condition_items", {
  ...base(),
  reportId: uuid("report_id").notNull().references(() => conditionReports.id),
  system: text("system").notNull(),
  item: text("item").notNull(),
  status: checkEnum("status").notNull(),
  note: text("note"),
  photoFileId: uuid("photo_file_id"),
  /** a work-order photo (work_order_photos.id) taken for this finding */
  photoId: uuid("photo_id"),
  recommendedVariantId: uuid("recommended_variant_id"),
  recommendedText: text("recommended_text"),
  recommendedPricePt: money("recommended_price_pt"),
});

export const statements = pgTable("statements", {
  ...base(),
  /** assigned by the server at finalize, gap-free (D-16) */
  number: bigint("number", { mode: "number" }).notNull(),
  kind: stKindEnum("kind").notNull().default("statement"),
  workOrderId: uuid("work_order_id").references(() => workOrders.id),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  statementDate: text("statement_date").notNull(),
  exitAt: ts("exit_at"),
  discounts: jsonb("discounts").notNull(),
  taxExempt: boolean("tax_exempt").notNull().default(false),
  /** full totals snapshot from @jc/core computeTotals, frozen at save */
  totals: jsonb("totals").notNull(),
  amountDuePt: money("amount_due_pt").notNull(),
  notDone: text("not_done"),
  status: stStatusEnum("status").notNull().default("final"),
  cancelReason: text("cancel_reason"),
  cancelledAt: ts("cancelled_at"),
  version: integer("version").notNull().default(1),
  /** Direct sale to a counter buyer (phase L): the typed name and mobile; the customer is then the hidden «عميل كاونتر». */
  buyerName: text("buyer_name"),
  buyerMobile: text("buyer_mobile"),
}, (t) => [uniqueIndex("statements_kind_number_uq").on(t.kind, t.number), index("statements_customer_ix").on(t.customerId)]);

export const docLines = pgTable("doc_lines", {
  ...base(), ...archived(),
  workOrderId: uuid("work_order_id").references(() => workOrders.id),
  statementId: uuid("statement_id").references(() => statements.id),
  category: categoryEnum("category").notNull(),
  itemId: uuid("item_id").references(() => items.id),
  variantId: uuid("variant_id").references(() => itemVariants.id),
  code: text("code"),
  name: text("name").notNull(),
  grade: gradeEnum("grade"),
  unit: text("unit"),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
  unitPricePt: money("unit_price_pt").notNull(),
  technicianId: uuid("technician_id").references(() => technicians.id),
  finishedAt: ts("finished_at"),
  /** stock already moved for this line (issued to the work order or sold) */
  stockQtyMilli: bigint("stock_qty_milli", { mode: "number" }).notNull().default(0),
  /** the customer brought this part: price 0, no stock move, only the labor is charged */
  customerSupplied: boolean("customer_supplied").notNull().default(false),
}, (t) => [index("lines_wo_ix").on(t.workOrderId), index("lines_statement_ix").on(t.statementId)]);

export const statementRevisions = pgTable("statement_revisions", {
  ...base(),
  statementId: uuid("statement_id").notNull().references(() => statements.id),
  revNo: integer("rev_no").notNull(),
  reason: text("reason").notNull(),
  before: jsonb("before").notNull(),
  after: jsonb("after").notNull(),
});

export const paymentMethods = pgTable("payment_methods", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  needsReference: boolean("needs_reference").notNull().default(false),
  isCredit: boolean("is_credit").notNull().default(false),
  isCash: boolean("is_cash").notNull().default(false),
  sort: integer("sort").notNull(),
  active: boolean("active").notNull().default(true),
});

export const payments = pgTable("payments", {
  ...base(),
  statementId: uuid("statement_id").references(() => statements.id),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  methodId: text("method_id").notNull().references(() => paymentMethods.id),
  /** refunds are negative */
  amountPt: money("amount_pt").notNull(),
  reference: text("reference"),
  kind: payKindEnum("kind").notNull(),
  paidAt: ts("paid_at").notNull(),
}, (t) => [index("payments_statement_ix").on(t.statementId), index("payments_customer_ix").on(t.customerId)]);

/** Positive = the customer owes the shop. Balance = Σ amount. */
export const customerLedger = pgTable("customer_ledger", {
  ...base(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  amountPt: money("amount_pt").notNull(),
  kind: text("kind").notNull(),
  refType: text("ref_type"),
  refId: uuid("ref_id"),
}, (t) => [index("cledger_customer_ix").on(t.customerId)]);

export const suppliers = pgTable("suppliers", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  nameKey: text("name_key").notNull(),
  contact: text("contact"),
  phone: text("phone"),
  whatsapp: text("whatsapp"),
  address: text("address"),
  notes: text("notes"),
  openingBalancePt: money("opening_balance_pt").notNull().default(0),
  /** How the shop usually pays this supplier, and where to send a transfer (account / InstaPay). */
  paymentMethodId: text("payment_method_id").references(() => paymentMethods.id),
  paymentDetails: text("payment_details"),
});

export const purchases = pgTable("purchases", {
  ...base(),
  number: bigint("number", { mode: "number" }).notNull(),
  kind: text("kind").notNull().default("invoice"), // invoice | return | old (an invoice from before the system: money only, no stock)
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  purchaseDate: text("purchase_date").notNull(),
  payment: text("payment").notNull(), // paid | credit | partial
  totalPt: money("total_pt").notNull(),
  supplierRef: text("supplier_ref"),
  /** paid when it was recorded (partial or paid); null on rows from before phase L */
  paidPt: money("paid_pt"),
  dueDate: text("due_date"),
  note: text("note"),
}, (t) => [uniqueIndex("purchases_kind_number_uq").on(t.kind, t.number)]);

export const purchaseLines = pgTable("purchase_lines", {
  ...base(),
  purchaseId: uuid("purchase_id").notNull().references(() => purchases.id),
  variantId: uuid("variant_id").notNull().references(() => itemVariants.id),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
  unitCostPt: money("unit_cost_pt").notNull(),
});

/** Positive = the shop owes the supplier. */
export const supplierLedger = pgTable("supplier_ledger", {
  ...base(),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  amountPt: money("amount_pt").notNull(),
  kind: text("kind").notNull(),
  refType: text("ref_type"),
  refId: uuid("ref_id"),
  /** Payments (phase L): how, when, and whether the cash left the shop drawer. */
  methodId: text("method_id").references(() => paymentMethods.id),
  reference: text("reference"),
  note: text("note"),
  fromCash: boolean("from_cash"),
  paidAt: ts("paid_at"),
});

export const cashSessions = pgTable("cash_sessions", {
  ...base(),
  openedAt: ts("opened_at").notNull(),
  openingPt: money("opening_pt").notNull(),
  closedAt: ts("closed_at"),
  closedBy: uuid("closed_by"),
  expectedPt: money("expected_pt"),
  countedPt: money("counted_pt"),
  differencePt: money("difference_pt"),
  note: text("note"),
});

/** Append-only. A session's expected cash = opening + Σ movements between its open and close times. */
export const cashMovements = pgTable("cash_movements", {
  ...base(),
  amountPt: money("amount_pt").notNull(),
  kind: text("kind").notNull(), // statement_payment | debt_payment | refund | expense | supplier_payment | deposit | withdrawal
  refType: text("ref_type"),
  refId: uuid("ref_id"),
  note: text("note"),
  movedAt: ts("moved_at").notNull(),
}, (t) => [index("cash_moved_ix").on(t.movedAt)]);

export const expenseCategories = pgTable("expense_categories", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  /** spent outside the shop (machining, Uber, food) rather than a fixed shop cost */
  outside: boolean("outside").notNull().default(false),
});
export const expenses = pgTable("expenses", {
  ...base(),
  categoryId: uuid("category_id").notNull().references(() => expenseCategories.id),
  amountPt: money("amount_pt").notNull(),
  spentAt: ts("spent_at").notNull(),
  paidBy: text("paid_by"),
  notes: text("notes"),
  fileId: uuid("file_id"),
  fromCash: boolean("from_cash").notNull().default(true),
  workOrderId: uuid("work_order_id").references(() => workOrders.id),
  supplier: text("supplier"),
  paymentMethodId: text("payment_method_id").references(() => paymentMethods.id),
  /** the service line this expense billed to the customer on its work order */
  billLineId: uuid("bill_line_id").references(() => docLines.id),
});

/** The owners and their share of the net profit (basis points, all active shares total 10000). */
export const partners = pgTable("partners", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  shareBp: integer("share_bp").notNull(),
});
/** Money a partner took out (negative = paid back). Append-only. */
export const partnerWithdrawals = pgTable("partner_withdrawals", {
  ...base(),
  partnerId: uuid("partner_id").notNull().references(() => partners.id),
  amountPt: money("amount_pt").notNull(),
  takenAt: ts("taken_at").notNull(),
  fromCash: boolean("from_cash").notNull().default(true),
  note: text("note"),
}, (t) => [index("partner_withdrawals_partner_ix").on(t.partnerId, t.takenAt)]);

/**
 * Employee file (ملف الموظف): one per person who works at the shop, linked to at most one technician and one user.
 * A trigger makes one for every new user and technician (0012). Not a ledger: edits are audited.
 */
export const employees = pgTable("employees", {
  ...base(), ...archived(),
  name: text("name").notNull(),
  job: text("job"),
  phone: text("phone"),
  hireDate: text("hire_date"), // YYYY-MM-DD
  baseSalaryPt: money("base_salary_pt").notNull().default(0),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  technicianId: uuid("technician_id").references(() => technicians.id),
  userId: uuid("user_id").references(() => users.id),
}, (t) => [uniqueIndex("employees_technician_uq").on(t.technicianId), uniqueIndex("employees_user_uq").on(t.userId)]);

/** One salary paid for one employee and month, with every amount saved. Append-only: a cancel is a negated row with reversal_of. */
export const salaryPayments = pgTable("salary_payments", {
  ...base(),
  employeeId: uuid("employee_id").notNull().references(() => employees.id),
  month: text("month").notNull(), // YYYY-MM
  basePt: money("base_pt").notNull(),
  bonusPt: money("bonus_pt").notNull(),
  deductionPt: money("deduction_pt").notNull(),
  advancePt: money("advance_pt").notNull(),
  debtPt: money("debt_pt").notNull(),
  netPt: money("net_pt").notNull(),
  paidAt: ts("paid_at").notNull(),
  fromCash: boolean("from_cash").notNull(),
  note: text("note"),
  reversalOf: uuid("reversal_of").references((): AnyPgColumn => salaryPayments.id),
}, (t) => [
  index("salary_payments_employee_month_ix").on(t.employeeId, t.month),
  uniqueIndex("salary_payments_reversal_uq").on(t.reversalOf).where(sql`reversal_of is not null`),
]);

export const bonuses = pgTable("bonuses", {
  ...base(),
  employeeId: uuid("employee_id").references(() => employees.id),
  userId: uuid("user_id").references(() => users.id),
  technicianId: uuid("technician_id").references(() => technicians.id),
  amountPt: money("amount_pt").notNull(),
  givenAt: ts("given_at").notNull(),
  reason: text("reason").notNull(),
  statementId: uuid("statement_id").references(() => statements.id),
});

/**
 * Money between the shop and one engineer (userId) or technician: advance (سلفة/مسحوبات) and debt (مديونية) add to what
 * the person owes, repayment (سداد) takes from it, expense (مصروف) is spent on them and counts against profit. Append-only.
 */
export const staffEntries = pgTable("staff_entries", {
  ...base(),
  employeeId: uuid("employee_id").references(() => employees.id),
  userId: uuid("user_id").references(() => users.id),
  technicianId: uuid("technician_id").references(() => technicians.id),
  kind: text("kind").notNull(), // advance | debt | repayment | expense | deduction
  amountPt: money("amount_pt").notNull(),
  at: ts("at").notNull(),
  fromCash: boolean("from_cash").notNull().default(false),
  note: text("note"),
  /** The salary payment (or its cancel) that wrote this repayment or debt. */
  salaryId: uuid("salary_id").references(() => salaryPayments.id),
  approvedBy: uuid("approved_by").references(() => users.id),
  paymentMethodId: text("payment_method_id").references(() => paymentMethods.id),
}, (t) => [index("staff_entries_at_ix").on(t.at), index("staff_entries_employee_ix").on(t.employeeId, t.at)]);

/** Manual check-in/out per employee and Cairo day (phase L); the fingerprint machine will write here too (source). */
export const attendance = pgTable("attendance", {
  ...base(),
  employeeId: uuid("employee_id").notNull().references(() => employees.id),
  day: text("day").notNull(), // YYYY-MM-DD, Cairo
  checkIn: ts("check_in"),
  checkOut: ts("check_out"),
  note: text("note"),
  source: text("source").notNull().default("manual"),
}, (t) => [uniqueIndex("attendance_employee_day_uq").on(t.employeeId, t.day), index("attendance_day_ix").on(t.day)]);

export const reminders = pgTable("reminders", {
  ...base(), ...archived(),
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  customerId: uuid("customer_id").references(() => customers.id),
  dueDate: text("due_date"),
  dueKm: integer("due_km"),
  kind: text("kind").notNull(),
  note: text("note"),
  doneAt: ts("done_at"),
});

export const shareTokens = pgTable("share_tokens", {
  ...base(),
  tokenHash: text("token_hash").notNull(),
  docType: text("doc_type").notNull(),
  docId: uuid("doc_id").notNull(),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
}, (t) => [uniqueIndex("share_token_uq").on(t.tokenHash)]);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey(),
  at: ts("at").notNull().defaultNow(),
  userId: uuid("user_id"),
  deviceId: text("device_id"),
  action: text("action").notNull(),
  entity: text("entity"),
  entityId: text("entity_id"),
  before: jsonb("before"),
  after: jsonb("after"),
  ip: text("ip"),
}, (t) => [index("audit_at_ix").on(t.at), index("audit_entity_ix").on(t.entity, t.entityId)]);

export const numberSeries = pgTable("number_series", {
  series: text("series").primaryKey(),
  nextValue: bigint("next_value", { mode: "number" }).notNull(),
});

export const numberBlocks = pgTable("number_blocks", {
  id: uuid("id").primaryKey(),
  series: text("series").notNull(),
  deviceId: text("device_id").notNull(),
  fromValue: bigint("from_value", { mode: "number" }).notNull(),
  toValue: bigint("to_value", { mode: "number" }).notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const syncMutations = pgTable("sync_mutations", {
  mutationId: uuid("mutation_id").primaryKey(),
  deviceId: text("device_id"),
  userId: uuid("user_id"),
  result: jsonb("result"),
  at: ts("at").notNull().defaultNow(),
});

export const salesReturns = pgTable("sales_returns", {
  ...base(),
  number: bigint("number", { mode: "number" }).notNull(),
  statementId: uuid("statement_id").notNull().references(() => statements.id),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  totalPt: money("total_pt").notNull(),
  refundMethodId: text("refund_method_id").notNull().references(() => paymentMethods.id),
  reason: text("reason").notNull(),
}, (t) => [uniqueIndex("sales_returns_number_uq").on(t.number)]);

export const salesReturnLines = pgTable("sales_return_lines", {
  ...base(),
  returnId: uuid("return_id").notNull().references(() => salesReturns.id),
  lineId: uuid("line_id").notNull().references(() => docLines.id),
  variantId: uuid("variant_id").references(() => itemVariants.id),
  qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
  valuePt: money("value_pt").notNull(),
});

/**
 * A ping (تنبيه): someone with ping.send asks a staff member to do a job, and the server repeats the notification every
 * `every_min` minutes until the person taps «تمام» (acked), the sender stops it, the job is seen done (register_car: the person
 * opened a work order after the ping), or `max_sends` is reached. Not synced to devices; read online.
 */
export const pings = pgTable("pings", {
  id: uuid("id").primaryKey(),
  fromUserId: uuid("from_user_id").notNull().references(() => users.id),
  toUserId: uuid("to_user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(), // register_car | custom | payment_confirm
  message: text("message").notNull(),
  everyMin: integer("every_min").notNull(),
  maxSends: integer("max_sends").notNull(),
  sentCount: integer("sent_count").notNull().default(0),
  lastSentAt: ts("last_sent_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** set once: acked (the person said done), stopped (sender), done (job seen), expired (max sends) */
  endedAt: ts("ended_at"),
  endReason: text("end_reason"),
  /** payment_confirm: the payment the person is asked about, and their answer (yes = it arrived, no = it did not). */
  refId: uuid("ref_id"),
  answer: text("answer"),
}, (t) => [index("pings_to_ix").on(t.toUserId, t.endedAt), index("pings_ref_ix").on(t.refId)]);

/** One browser or home-screen app that agreed to get Web Push notifications for a user. */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  deviceId: text("device_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("push_endpoint_uq").on(t.endpoint), index("push_user_ix").on(t.userId)]);
