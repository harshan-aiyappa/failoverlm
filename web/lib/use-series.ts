"use client";
import { useMemo } from "react";
import type { Line } from "@/components/charts/time-series";
import type { Breakdown, Series } from "./contracts";
import { toBars, toLines } from "./series";

/**
 * toLines and toBars, kept while their input is unchanged. TanStack Query keeps an unchanged part of a
 * refetched answer as the same object, so a poll that changed nothing hands each chart the same lines,
 * and the chart skips its redraw (EChart redraws when its `build` changes). Pass labels, tones, orders
 * and options as constants or memoised values: a literal written in the render is new every time.
 */
export function useLines(series: Series | undefined, label: string, tones?: Record<string, Line["tone"]>, order?: string[]): Line[] {
  return useMemo(() => toLines(series, label, tones, order), [series, label, tones, order]);
}

export function useBars(rows: Breakdown | undefined, labels: string[], options?: { limit?: number; colorBy?: string }) {
  return useMemo(() => toBars(rows, labels, options), [rows, labels, options]);
}
