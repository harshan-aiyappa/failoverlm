import {
  Activity,
  Boxes,
  FlaskConical,
  GitFork,
  KeyRound,
  LayoutDashboard,
  ListTree,
  type LucideIcon,
  Receipt,
  Server,
  Settings,
  ShieldCheck,
} from "lucide-react";

export interface NavItem {
  href: string;
  title: string;
  /** Shown in the command palette and as the page's lead. */
  summary: string;
  icon: LucideIcon;
  keywords: string[];
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    label: "Monitor",
    items: [
      { href: "/", title: "Overview", summary: "Requests, the share that went well, failovers and spend", icon: LayoutDashboard, keywords: ["home", "dashboard", "slo"] },
      { href: "/providers", title: "Providers", summary: "Each upstream: where it is, its limits, how its attempts end", icon: Server, keywords: ["upstream", "ollama", "openrouter", "gemini"] },
      { href: "/models", title: "Models", summary: "Every model a route can use, and its price", icon: Boxes, keywords: ["targets", "prices"] },
      { href: "/routing", title: "Routing and failover", summary: "Each route's chain of targets and how it fails over", icon: GitFork, keywords: ["routes", "continuation", "prefill", "fallback"] },
    ],
  },
  {
    label: "Traffic",
    items: [
      { href: "/requests", title: "Request logs", summary: "Each attempt, its outcome and cost", icon: ListTree, keywords: ["logs", "attempts", "ledger"] },
      { href: "/usage", title: "Usage and costs", summary: "Tokens and spend by model and route", icon: Receipt, keywords: ["tokens", "cost", "spend", "billing"] },
    ],
  },
  {
    label: "Controls",
    items: [
      { href: "/budgets", title: "Budgets and limits", summary: "Daily caps per tenant and feature, and refusals", icon: ShieldCheck, keywords: ["caps", "tenants", "rate limit"] },
      { href: "/keys", title: "API keys", summary: "Tenant keys: list, make and revoke", icon: KeyRound, keywords: ["auth", "tokens", "rotate", "revoke"] },
    ],
  },
  {
    label: "Tools",
    items: [
      { href: "/playground", title: "Failover playground", summary: "Send a message through the gateway and watch it fail over", icon: FlaskConical, keywords: ["chat", "test", "try", "stream"] },
      { href: "/settings", title: "Settings", summary: "Theme, motion, data sources and what's connected", icon: Settings, keywords: ["theme", "dark", "motion", "animation", "sources", "about"] },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((group) => group.items);

export function navItemFor(pathname: string): NavItem | undefined {
  if (pathname === "/") return NAV_ITEMS[0];
  return NAV_ITEMS.find((item) => item.href !== "/" && (pathname === item.href || pathname.startsWith(`${item.href}/`)));
}

/** The status-bar icon: a pulse for "live". */
export const LiveIcon = Activity;
