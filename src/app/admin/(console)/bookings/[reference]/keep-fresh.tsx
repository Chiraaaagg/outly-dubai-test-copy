"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { bookingPageStampAction } from "@/app/admin/_actions/bookings";
import { reach } from "@/app/admin/_components/desk/home/reach";
import { refreshWhileVisible } from "@/components/pay/pay-state";
import { fieldsInUse, freshDelayMs } from "./keep-fresh-rules";

/**
 * Keeps the open order page up to date: a cancellation that TravelDesk did not
 * make, or made late, brings its buttons without a reload. It asks quietly for
 * the page's stamp and reads the page again only when that differs, so a lost
 * connection never replaces the page. A form can disappear with such a read,
 * so nothing is read while a field holds typed text or a dialog is open; the
 * next round looks again.
 */
export function KeepFresh({ reference, stamp, waiting, lastDay }: { reference: string; stamp: string; waiting: boolean; lastDay: string | null }) {
  const router = useRouter();
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const since = Date.now();
    const delay = () => freshDelayMs(waiting, Date.now() - since, lastDay, Date.now());
    if (delay() === null) return;
    let left = false;
    const inUse = () => Boolean(mark.current?.parentElement && fieldsInUse(mark.current.parentElement));
    const ask = async () => {
      if (inUse()) return true;
      const now = await reach(() => bookingPageStampAction(reference));
      if (!left && now.ok && now.data.stamp !== stamp && !inUse()) router.refresh();
      return now.ok;
    };
    const stop = refreshWhileVisible(ask, document, delay);
    return () => {
      left = true;
      stop();
    };
  }, [router, reference, stamp, waiting, lastDay]);
  // Its parent is the page, whose fields are looked at.
  return <span ref={mark} hidden />;
}
