import type { Metadata } from "next";
import { readEnv } from "@/lib/server/env";
import { PlaygroundView } from "./playground-view";

export const metadata: Metadata = { title: "Failover playground" };

export default function PlaygroundPage() {
  // Whether a local test stack is set at all: known on the server, so the break panel (or the note
  // saying how to get one) is in place on the first paint instead of pushing the form down later.
  return <PlaygroundView stackSet={readEnv().FAILOVERLM_LOCAL_STACK_URL !== undefined} />;
}
