import type { ReactNode } from "react";
import { ShowMoney } from "@jc/ui";
import { match, useHashPath, useSession } from "./lib";
import { can, type Action } from "@jc/core";
import { Shell } from "./shell/Shell";
import { ErrorBoundary } from "./shell/ErrorBoundary";
import { Login } from "./screens/Login";
import { ChangePassword } from "./screens/ChangePassword";
import { Dashboard } from "./screens/Dashboard";
import { Home } from "./screens/Home";
import { PartnersScreen } from "./screens/Partners";
import { StaffMoney, StaffPerformance } from "./screens/Staff";
import { StaffAttendance } from "./screens/Attendance";
import { EmployeeFile, StaffEmployees } from "./screens/Employees";
import { StaffSalaries } from "./screens/Salaries";
import { PingsScreen } from "./screens/Pings";
import { ActivityLog } from "./screens/ActivityLog";
import { Logins } from "./screens/Logins";
import { StockCounts } from "./screens/Counts";
import { StockCountDetail } from "./screens/CountDetail";
import { Reception } from "./screens/Reception";
import { Intake } from "./screens/Intake";
import { WorkOrderScreen } from "./screens/WorkOrder";
import { StatementScreen } from "./screens/Statement";
import { Statements } from "./screens/Statements";
import { SalesReturnScreen } from "./screens/SalesReturn";
import { ConditionReport } from "./screens/ConditionReport";
import { Items, ItemDetail } from "./screens/Items";
import { Suppliers } from "./screens/Suppliers";
import { Customers, CustomerFile } from "./screens/Customers";
import { CashDrawer } from "./screens/CashDrawer";
import { ShopCosts } from "./screens/ShopCosts";
import { Reports } from "./screens/Reports";
import { Alerts } from "./screens/Alerts";
import { SettingsScreen, UsersScreen } from "./screens/Settings";
import { NoAccess } from "./screens/NoAccess";
import { DirectSale } from "./screens/DirectSale";
import { PrintStatement, PrintDraftStatement, PrintJobCard, PrintCondition, PrintReceipt, PrintReport, PrintLabels, PrintStockCount } from "./print/Prints";
import { LabelMaker } from "./screens/Labels";
import { PublicStatus } from "./screens/PublicStatus";

type Route = { path: string; render: (p: Record<string, string>) => ReactNode; perm?: Action; bare?: boolean };
const routes: Route[] = [
  { path: "/", render: () => <Home /> },
  { path: "/board", render: () => <Dashboard /> },
  { path: "/users", render: () => <UsersScreen />, perm: "settings.manage" },
  { path: "/activity", render: () => <ActivityLog />, perm: "audit.view" },
  { path: "/devices", render: () => <Logins /> },
  { path: "/reception", render: () => <Reception /> },
  { path: "/intake", render: () => <Intake /> },
  { path: "/direct-sale", render: () => <DirectSale /> },
  { path: "/work-orders/:id", render: (p) => <WorkOrderScreen id={p.id} /> },
  { path: "/condition/:id", render: (p) => <ConditionReport id={p.id} /> },
  { path: "/statements", render: () => <Statements /> },
  { path: "/statements/new", render: () => <StatementScreen /> },
  { path: "/statements/:id", render: (p) => <StatementScreen id={p.id} /> },
  { path: "/statements/:id/return", render: (p) => <SalesReturnScreen id={p.id} />, perm: "salesReturn.manage" },
  { path: "/items", render: () => <Items />, perm: "item.view" },
  { path: "/items/:id", render: (p) => <ItemDetail id={p.id} />, perm: "item.view" },
  { path: "/labels", render: () => <LabelMaker />, perm: "label.print" },
  { path: "/stock-counts", render: () => <StockCounts />, perm: "stockCount.enter" },
  { path: "/stock-counts/:id", render: (p) => <StockCountDetail key={p.id} id={p.id} />, perm: "stockCount.enter" },
  { path: "/customers", render: () => <Customers /> },
  { path: "/customers/:id", render: (p) => <CustomerFile id={p.id} /> },
  { path: "/cars/:id", render: (p) => <CustomerFile vehicleId={p.id} /> },
  { path: "/suppliers", render: () => <Suppliers />, perm: "supplier.manage" },
  { path: "/cash", render: () => <CashDrawer />, perm: "cash.manage" },
  { path: "/shop-costs", render: () => <ShopCosts key="shop" />, perm: "cash.manage" },
  { path: "/outside-costs", render: () => <ShopCosts key="outside" outside />, perm: "cash.manage" },
  { path: "/reports", render: () => <Reports />, perm: "report.view" },
  { path: "/alerts", render: () => <Alerts /> },
  { path: "/partners", render: () => <PartnersScreen />, perm: "partners.manage" },
  { path: "/finance/daily", render: () => <Reports key="daily" fixed="daily" preset="day" />, perm: "report.view" },
  { path: "/finance/income", render: () => <Reports key="income" fixed="income" />, perm: "report.view" },
  { path: "/staff", render: () => <StaffEmployees />, perm: "staff.manage" },
  { path: "/pings", render: () => <PingsScreen />, perm: "ping.send" },
  { path: "/staff/employee/:id", render: (p) => <EmployeeFile id={p.id} />, perm: "staff.manage" },
  { path: "/staff/salaries", render: () => <StaffSalaries />, perm: "staff.manage" },
  { path: "/staff/performance", render: () => <StaffPerformance />, perm: "staff.manage" },
  { path: "/staff/money", render: () => <StaffMoney />, perm: "staff.manage" },
  { path: "/staff/attendance", render: () => <StaffAttendance />, perm: "attendance.manage" },
  { path: "/settings", render: () => <SettingsScreen />, perm: "settings.manage" },
  { path: "/print/statement/:id", render: (p) => <PrintStatement id={p.id} />, bare: true },
  { path: "/print/draft-statement/:id", render: (p) => <PrintDraftStatement id={p.id} />, bare: true },
  { path: "/print/receipt/:id", render: (p) => <PrintReceipt id={p.id} />, bare: true },
  { path: "/print/job-card/:id", render: (p) => <PrintJobCard id={p.id} />, bare: true },
  { path: "/print/condition/:id", render: (p) => <PrintCondition id={p.id} />, bare: true },
  { path: "/print/labels", render: () => <PrintLabels />, bare: true },
  // The server's stockCount.enter guards the data.
  { path: "/print/stock-count/:id", render: (p) => <PrintStockCount id={p.id} />, bare: true },
  // No client gate: the server checks each report's own perm (payroll needs staff.manage, not report.view).
  { path: "/print/report/:id", render: (p) => <PrintReport id={p.id} />, bare: true },
];

export function App() {
  const path = useHashPath();
  const { user, ready, locking } = useSession();
  // The customer's status page (QR on prints) opens without a login.
  const pub = match("/s/:token", path);
  if (pub) return <PublicStatus token={pub.token} />;
  if (!ready) return null;
  // «تبديل المستخدم» ends the session (lib.tsx), so Back or any typed address lands here too, never in the last user's screens.
  if (!user || locking || path.startsWith("/login")) return <Login switching={path.startsWith("/login") && path.includes("switch=1")} />;
  if (user.mustChangePassword) return <ChangePassword forced />;
  if (path === "/change-password") return <ChangePassword />;
  for (const r of routes) {
    const params = match(r.path, path);
    if (!params) continue;
    if (r.bare) return <ShowMoney><ErrorBoundary key={path} full>{r.render(params)}</ErrorBoundary></ShowMoney>;
    return <Shell path={path}><ErrorBoundary key={path}>{r.perm && !can(user, r.perm) ? <NoAccess /> : r.render(params)}</ErrorBoundary></Shell>;
  }
  return <Shell path={path}><NoAccess missing /></Shell>;
}
