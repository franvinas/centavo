"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import type { Calendar as CalendarComponent } from "./calendar";

const loadCalendar = () => import("./calendar");

/**
 * The day picker (~20 kB gzipped) only appears inside an opened popover, so
 * it loads on demand instead of with every page that has a date field.
 */
export const LazyCalendar = dynamic<ComponentProps<typeof CalendarComponent>>(
  () => loadCalendar().then((module) => module.Calendar),
  {
    ssr: false,
    loading: () => <div className="h-[19rem] w-[17rem]" aria-busy="true" />,
  },
);

/** Start loading the calendar early, e.g. when a picker trigger is hovered. */
export function preloadCalendar() {
  void loadCalendar();
}
