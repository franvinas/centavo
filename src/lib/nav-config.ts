import {
  Home,
  Settings,
  LayoutDashboard,
  List,
  Grid3X3,
  BarChart3,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  labelKey: string;
  href: string;
  icon: LucideIcon;
  /** Extra routes that also mark this tab active (e.g. pages reached from it). */
  activeFor?: string[];
}

// Two tabs on each side of the center FAB. Categories are managed from
// Settings on mobile, so /categories keeps the Settings tab highlighted.
export const mobileNavItems: NavItem[] = [
  { labelKey: "nav.home", href: "/dashboard", icon: Home },
  { labelKey: "nav.expenses", href: "/expenses", icon: List },
  { labelKey: "nav.analytics", href: "/analytics", icon: BarChart3 },
  {
    labelKey: "nav.settings",
    href: "/settings",
    icon: Settings,
    activeFor: ["/categories"],
  },
];

export const desktopNavItems: NavItem[] = [
  { labelKey: "nav.dashboard", href: "/dashboard", icon: LayoutDashboard },
  { labelKey: "nav.allExpenses", href: "/expenses", icon: List },
  { labelKey: "nav.categories", href: "/categories", icon: Grid3X3 },
  { labelKey: "nav.analytics", href: "/analytics", icon: BarChart3 },
];

export const desktopBottomNavItems: NavItem[] = [
  { labelKey: "nav.settings", href: "/settings", icon: Settings },
];
