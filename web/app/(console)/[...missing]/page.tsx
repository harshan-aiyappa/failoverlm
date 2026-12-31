import { notFound } from "next/navigation";

/** Any address the console has no page for: show the 404 inside the console, sidebar and all. */
export default function Missing(): never {
  notFound();
}
