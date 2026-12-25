"use client";

import { StatusPill } from "@/app/admin/_components/ui";
import { fmtMinutes } from "../inquiry/format";
import { useClock } from "../inquiry/sla-countdown";

const SOON_MINUTES = 30;

/** How long a manager still has to answer. It turns to "Late" on an open page too, without speaking up for every row. */
export function AnswerLeft({ answerBy, serverNow }: { answerBy: string; serverNow: number }) {
  const minutes = (Date.parse(answerBy) - useClock(serverNow, 30_000)) / 60_000;
  if (minutes < 0) return <StatusPill tone="danger">Late</StatusPill>;
  return <StatusPill tone={minutes < SOON_MINUTES ? "warning" : "neutral"}>{fmtMinutes(minutes)} left</StatusPill>;
}
