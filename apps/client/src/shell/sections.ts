import { Banknote, BarChart3, BellRing, CarTaxiFront, Bell, CalendarDays, Landmark, Scale, CarFront, ClipboardCheck, FileText, Fingerprint, HandCoins, History, Handshake, HardHat, LayoutDashboard, Package, QrCode, Receipt, TrendingUp, Truck, UserRoundCog, Users, Wallet, type LucideIcon } from "lucide-react";
import { BILL_READERS, can, type Action, type PermissionHolder, type Section } from "@jc/core";

export type NavItem = { to: string; label: string; icon: LucideIcon; perm?: Action; /** any one of these switches shows it */ anyOf?: readonly Action[]; count?: true; /** the phone sub-tab, where width is short */ short?: string };
export type AppSection = { id: Section; label: string; short: string; sub: string; icon: LucideIcon; nav: NavItem[] };

/** The home tiles. A tile (and each page in it) shows only to users with the page's permission. */
export const SECTIONS: AppSection[] = [
  {
    id: "reception", label: "الاستقبال", short: "الاستقبال", sub: "السيارات في الورشة، العملاء، البيانات والمذكرات", icon: CarFront,
    nav: [
      { to: "/board", label: "لوحة الورشة", short: "اللوحة", icon: LayoutDashboard },
      { to: "/reception", label: "الاستقبال", short: "الاستقبال", icon: CarFront, count: true },
      { to: "/statements", label: "بيانات العملاء", short: "البيانات", icon: FileText, anyOf: BILL_READERS },
      { to: "/customers", label: "العملاء والسيارات", short: "العملاء", icon: Users },
      { to: "/alerts", label: "المذكرات والتنبيهات", short: "التذكيرات", icon: Bell },
    ],
  },
  {
    id: "inventory", label: "المخزن", short: "المخزن", sub: "الأصناف والأرصدة، الجرد، الملصقات، الموردين والمشتريات", icon: Package,
    nav: [
      { to: "/items", label: "الأصناف والأرصدة", short: "الأصناف", icon: Package, perm: "item.view" },
      { to: "/stock-counts", label: "الجرد", short: "الجرد", icon: ClipboardCheck, perm: "stockCount.enter" },
      { to: "/labels", label: "ملصقات الأصناف", short: "الملصقات", icon: QrCode, perm: "label.print" },
      { to: "/suppliers", label: "الموردين والمشتريات", short: "الموردين", icon: Truck, perm: "supplier.manage" },
    ],
  },
  {
    id: "accounts", label: "المالية", short: "المالية", sub: "التقرير اليومي، قائمة الدخل، الخزنة والمصروفات، كل التقارير، وأرباح الشركاء", icon: Landmark,
    nav: [
      { to: "/finance/daily", label: "التقرير اليومي", short: "اليومي", icon: CalendarDays, perm: "report.view" },
      { to: "/finance/income", label: "قائمة الدخل", short: "الدخل", icon: Scale, perm: "report.view" },
      { to: "/cash", label: "صندوق الكاش", short: "الكاش", icon: Wallet, perm: "cash.manage" },
      { to: "/shop-costs", label: "مصاريف المحل", short: "المصاريف", icon: Receipt, perm: "cash.manage" },
      { to: "/outside-costs", label: "مصاريف خارج المحل", short: "برا المحل", icon: CarTaxiFront, perm: "cash.manage" },
      { to: "/reports", label: "كل التقارير", short: "التقارير", icon: BarChart3, perm: "report.view" },
      { to: "/partners", label: "الشركاء", short: "الشركاء", icon: Handshake, perm: "partners.manage" },
    ],
  },
  {
    // /staff last: a nav entry matches every path that starts with its own.
    id: "staff", label: "الموظفين", short: "الموظفين", sub: "ملفات الموظفين، أداء المهندسين والفنيين، المرتبات، السلف والمصروفات والمديونيات، الحضور والانصراف", icon: HardHat,
    nav: [
      { to: "/staff/performance", label: "الأداء", short: "الأداء", icon: TrendingUp, perm: "staff.manage" },
      { to: "/staff/salaries", label: "المرتبات", short: "المرتبات", icon: Banknote, perm: "staff.manage" },
      { to: "/staff/money", label: "السلف والمصروفات", short: "السلف", icon: HandCoins, perm: "staff.manage" },
      { to: "/staff/attendance", label: "الحضور والانصراف", short: "الحضور", icon: Fingerprint, perm: "attendance.manage" },
      { to: "/pings", label: "تنبيه الشغالين", short: "تنبيه", icon: BellRing, perm: "ping.send" },
      { to: "/staff", label: "الموظفين", short: "الملفات", icon: Users, perm: "staff.manage" },
    ],
  },
  {
    id: "users", label: "المستخدمين", short: "المستخدمين", sub: "الحسابات والصلاحيات وسجل العمليات", icon: UserRoundCog,
    nav: [
      { to: "/users", label: "المستخدمين والصلاحيات", short: "الحسابات", icon: UserRoundCog, perm: "settings.manage" },
      { to: "/activity", label: "سجل العمليات", short: "السجل", icon: History, perm: "audit.view" },
    ],
  },
];

export const visibleNav = (s: AppSection, who: PermissionHolder | null | undefined) => s.nav.filter((n) => (!n.perm || can(who, n.perm)) && (!n.anyOf || n.anyOf.some((a) => can(who, a))));
export const visibleSections = (who: PermissionHolder | null | undefined) => SECTIONS.filter((s) => visibleNav(s, who).length > 0);

/** The nav entry a path belongs to (detail pages light up their list page). */
export function activeNav(path: string): string {
  if (path.startsWith("/work-orders") || path.startsWith("/intake") || path.startsWith("/condition") || path.startsWith("/direct-sale")) return "/reception";
  if (path.startsWith("/cars")) return "/customers";
  return SECTIONS.flatMap((s) => s.nav).find((n) => path.startsWith(n.to))?.to ?? "";
}
/** A page reached from the menu (no back arrow on the phone), as opposed to a detail page under it. */
export const isNavRoot = (path: string) => path === "/" || SECTIONS.some((s) => s.nav.some((n) => n.to === path));
export const navLabel = (path: string) => SECTIONS.flatMap((s) => s.nav).find((n) => n.to === activeNav(path))?.label;

export const sectionOf = (path: string) => SECTIONS.find((s) => s.nav.some((n) => n.to === activeNav(path)));
