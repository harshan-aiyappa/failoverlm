import type { Metadata } from "next";
import { RoutingView } from "./routing-view";

export const metadata: Metadata = { title: "Routing and failover" };

export default function RoutingPage() {
  return <RoutingView />;
}
