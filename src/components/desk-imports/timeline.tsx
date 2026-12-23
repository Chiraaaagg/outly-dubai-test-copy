/*
 * Timeline, imported from 21st.dev.
 * Author: cubby-ui. Source: https://21st.dev/@cubby-ui/components/timeline (demo id 28295), retrieved 23 Dec 2026.
 * Licence: 21st.dev, owner's Pro licence.
 * Edits: vertical only; colours mapped to OUTLYY tokens (done = success); no transitions, because a state is a stored fact and
 * appears at once; an ordered list with aria-current, so the order and the current step are read out; tighter spacing for the rail.
 */
"use client";

import * as React from "react";
import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils";

const timelineIndicatorVariants = cva("absolute top-0 -left-6 flex size-6 -translate-x-1/2 items-center justify-center rounded-full border-2 [&_svg]:size-3.5", {
  variants: {
    state: {
      pending: "border-ink-300 bg-paper text-ink-500",
      current: "border-[var(--color-info)] bg-[var(--color-info-bg)] text-[var(--color-info)]",
      completed: "border-[var(--color-success)] bg-[var(--color-success)] text-white",
    },
  },
  defaultVariants: { state: "pending" },
});

const TimelineContext = React.createContext<{ activeStep: number } | undefined>(undefined);
const TimelineItemContext = React.createContext<{ step: number } | undefined>(undefined);

function useStepState(): "pending" | "current" | "completed" {
  const timeline = React.useContext(TimelineContext);
  const item = React.useContext(TimelineItemContext);
  if (!timeline || !item) throw new Error("Timeline parts must be used within a Timeline item");
  return item.step < timeline.activeStep ? "completed" : item.step === timeline.activeStep ? "current" : "pending";
}

/** `value` is the step in progress; every step before it is done. */
function Timeline({ value, className, ...props }: React.ComponentProps<"ol"> & { value: number }) {
  return (
    <TimelineContext.Provider value={{ activeStep: value }}>
      <ol data-slot="timeline" className={cn("group/timeline flex flex-col", className)} {...props} />
    </TimelineContext.Provider>
  );
}

function TimelineItem({ step, className, ...props }: React.ComponentProps<"li"> & { step: number }) {
  const active = React.useContext(TimelineContext)?.activeStep;
  return (
    <TimelineItemContext.Provider value={{ step }}>
      <li data-slot="timeline-item" aria-current={step === active ? "step" : undefined} className={cn("group/timeline-item relative ms-9 flex flex-1 flex-col gap-0.5 not-last:pb-5", className)} {...props} />
    </TimelineItemContext.Provider>
  );
}

function TimelineIndicator({ className, ...props }: React.ComponentProps<"div">) {
  const state = useStepState();
  return <div aria-hidden="true" data-slot="timeline-indicator" data-state={state} className={cn(timelineIndicatorVariants({ state }), className)} {...props} />;
}

function TimelineSeparator({ className, ...props }: React.ComponentProps<"div">) {
  const state = useStepState();
  return (
    <div
      aria-hidden="true"
      data-slot="timeline-separator"
      className={cn("absolute top-7 bottom-1 -left-6 w-0.5 -translate-x-1/2 group-last/timeline-item:hidden", state === "completed" ? "bg-[var(--color-success)]" : "bg-ink-200", className)}
      {...props}
    />
  );
}

function TimelineTitle({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="timeline-title" className={cn("text-[0.95rem] leading-6 font-semibold text-ink-900", className)} {...props} />;
}

function TimelineContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="timeline-content" className={cn("text-sm leading-relaxed text-ink-600", className)} {...props} />;
}

export { Timeline, TimelineContent, TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle };
