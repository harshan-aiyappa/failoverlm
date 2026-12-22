import type { Metadata } from "next";
import { Suspense } from "react";
import { BudgetsView } from "./budgets-view";

export const metadata: Metadata = { title: "Budgets and limits" };

export default function BudgetsPage() {
  return (
    <Suspense>
      <BudgetsView />
    </Suspense>
  );
}
