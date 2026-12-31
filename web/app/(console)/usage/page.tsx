import type { Metadata } from "next";
import { Suspense } from "react";
import { UsageView } from "./usage-view";

export const metadata: Metadata = { title: "Usage and costs" };

export default function UsagePage() {
  return (
    <Suspense>
      <UsageView />
    </Suspense>
  );
}
