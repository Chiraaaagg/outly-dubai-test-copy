"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { consumeAuthEvent, ensureClientContext, track } from "@/lib/analytics";
import { onConsentChange } from "@/lib/consent";
import {
  DEFAULT_CURRENCY,
  currencyFromCookieString,
  isDisplayCurrency,
  writeCurrencyCookie,
  type DisplayCurrency,
} from "@/lib/currency";
import type { CartItem } from "@/lib/types";
import { PRICE_LOCK_MINUTES } from "@/lib/pricing";
import { clearPaidMarker } from "@/lib/paid-booking";

/**
 * Client-side application state: currency, cart (trip builder), wishlist
 * and toasts. The compare tray was retired on 2 Dec 2026 (owner decision O-6).
 *
 * Persistence is localStorage for this build. In production the cart is a
 * server-side object keyed to the session so it survives across devices for
 * logged-in users (AC-CART-03) — the shape here is deliberately the same.
 */

const KEYS = {
  cart: "outlyy.cart.v1",
  wishlist: "outlyy.wishlist.v1",
  currency: "outlyy.currency.v1",
  lock: "outlyy.pricelock.v1",
};

export interface Toast {
  id: string;
  title: string;
  body?: string;
  tone: "success" | "error" | "info";
  action?: { label: string; href: string };
}

/**
 * The one "Undo" offer on screen after a removal (cart line, saved listing).
 * The pill that shows it lives in the toaster; this is only the state.
 */
export interface UndoOffer {
  id: string;
  message: string;
  undoLabel?: string;
  onUndo: () => void;
}

/** How long an undo offer stays before it clears itself. When it expires the removal simply stands. */
export const UNDO_TIMEOUT_MS = 8000;

/**
 * The cart with `item` put back at `index` (clamped to the cart's length).
 * A line whose id is already in the cart is not added twice: the same array comes back.
 */
export function insertCartItemAt(cart: CartItem[], item: CartItem, index: number): CartItem[] {
  if (cart.some((i) => i.id === item.id)) return cart;
  const at = Number.isFinite(index) ? Math.min(Math.max(0, Math.trunc(index)), cart.length) : cart.length;
  return [...cart.slice(0, at), item, ...cart.slice(at)];
}

/**
 * The saved list with `slug` put back at `index` (clamped to the list's length; at the end when no
 * index is given). A slug already on the list is not added twice: the same array comes back.
 */
export function insertSavedAt(saved: string[], slug: string, index?: number): string[] {
  if (saved.includes(slug)) return saved;
  const at =
    index !== undefined && Number.isFinite(index) ? Math.min(Math.max(0, Math.trunc(index)), saved.length) : saved.length;
  return [...saved.slice(0, at), slug, ...saved.slice(at)];
}

interface AppState {
  hydrated: boolean;
  /**
   * How many times the browser restored this document from its back-forward
   * cache. On each restore the cart is read from storage again; pages re-check
   * what they derived from storage when this changes.
   */
  restored: number;

  /** What the visitor sees. Storage stays INR+AED; USD is derived for display only. */
  currency: DisplayCurrency;
  setCurrency: (c: DisplayCurrency) => void;
  /** True when the edge geo put this visitor in the UAE — expat defaults. */
  inUAE: boolean;

  cart: CartItem[];
  addToCart: (item: CartItem) => void;
  removeFromCart: (id: string) => void;
  updateCartItem: (id: string, patch: Partial<CartItem>) => void;
  clearCart: () => void;
  cartTotalINR: number;
  cartTotalAED: number;
  /** Minutes remaining on the 20-minute price lock, or null when cart is empty. */
  priceLockMinutes: number | null;

  wishlist: string[];
  toggleWishlist: (slug: string) => void;
  isSaved: (slug: string) => boolean;


  toasts: Toast[];
  toast: (t: Omit<Toast, "id">) => void;
  dismissToast: (id: string) => void;

  /** The undo offer on screen, or null. */
  undo: UndoOffer | null;
  /** Shows an undo offer. Replaces any offer on screen; clears itself after `UNDO_TIMEOUT_MS`. */
  offerUndo: (o: Omit<UndoOffer, "id">) => void;
  dismissUndo: () => void;
  /**
   * Holds (`true`) or resumes (`false`) the undo offer's countdown: the pill holds it while it is
   * hovered or holds focus. On resume the offer gets the time it had left, not a fresh 8 seconds.
   */
  pauseUndo: (paused: boolean) => void;
  /**
   * Puts a removed cart line back at its old position and writes the cart to storage. Restores the
   * price-lock start that removing the last line cleared. Sends no analytics event and leaves the
   * paid-booking marker alone: this is not a new add.
   */
  restoreCartItem: (item: CartItem, index: number) => void;
  /**
   * Puts an unsaved listing back on the saved list (the Undo after an unsave), at `index` when given,
   * and writes the list to storage. Sends no `activity_saved` event: this is not a new save.
   */
  restoreSaved: (slug: string, index?: number) => void;
}

const Ctx = createContext<AppState | null>(null);

function read<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Flip the CSS switch that decides which of the three rendered prices is
 * visible. Touching one attribute on <html> is the whole cost of a currency
 * change: no re-render of any price, no reflow beyond the number itself.
 */
function applyCurrencyAttribute(currency: DisplayCurrency) {
  if (typeof document !== "undefined") document.documentElement.setAttribute("data-ccy", currency);
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode — state stays in memory for this session */
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [currency, setCurrencyState] = useState<DisplayCurrency>(DEFAULT_CURRENCY);
  const [inUAE, setInUAE] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [wishlist, setWishlist] = useState<string[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [lockStartedAt, setLockStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [restored, setRestored] = useState(0);
  const [undo, setUndo] = useState<UndoOffer | null>(null);
  const undoTimer = useRef<number | null>(null);
  /** The countdown of the offer on screen: when it ends, or how long it had left while held by `pauseUndo`. */
  const undoClock = useRef<{ id: string; endsAt: number; remaining: number | null } | null>(null);

  // Hydrate once on the client. Rendering identical markup on the server and
  // the first client pass avoids a hydration mismatch on cart/wishlist counts.
  useEffect(() => {
    setCart(read<CartItem[]>(KEYS.cart, []));
    setWishlist(read<string[]>(KEYS.wishlist, []));
    setLockStartedAt(read<number | null>(KEYS.lock, null));

    // Currency comes from the `outlyy_ccy` cookie, which the middleware
    // stamps from the edge geo header and the switcher overwrites. It is
    // already reflected in the DOM by the pre-paint script, so this is only
    // syncing React state to what the visitor is already looking at — no
    // flash, no second paint. The old timezone sniff is gone: it called every
    // Indian traveller sitting in a Dubai hotel a local.
    const fromCookie = currencyFromCookieString(typeof document !== "undefined" ? document.cookie : null);
    const stored = read<string | null>(KEYS.currency, null);
    const active: DisplayCurrency = fromCookie ?? (isDisplayCurrency(stored) ? stored : DEFAULT_CURRENCY);
    setInUAE(active === "AED");
    setCurrencyState(active);
    if (!fromCookie) writeCurrencyCookie(active);
    applyCurrencyAttribute(active);
    setHydrated(true);
  }, []);

  // Back-forward cache: Back restores the page as it was, with the cart as it was in memory. The status page may
  // have emptied the paid cart since (CO-19), so read it again, and let pages re-check (`restored`).
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      const stored = read<CartItem[]>(KEYS.cart, []);
      setCart((prev) => (JSON.stringify(prev) === JSON.stringify(stored) ? prev : stored));
      setLockStartedAt(read<number | null>(KEYS.lock, null));
      setRestored((n) => n + 1);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // First-party analytics identity + attribution cookies (outlyy_sid / outlyy_aid /
  // outlyy_attr). `submitInquiry` reads them back via `getClientContext()`.
  // Consent-gated inside `ensureClientContext`: before the visitor chooses,
  // this writes nothing. Re-run on a consent change so a fresh Accept captures
  // the landing URL immediately rather than on the next navigation.
  useEffect(() => {
    ensureClientContext();
    consumeAuthEvent();
    return onConsentChange(() => ensureClientContext());
  }, []);

  // Price-lock ticker. Only runs while a cart exists.
  useEffect(() => {
    if (!lockStartedAt || cart.length === 0) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [lockStartedAt, cart.length]);

  const setCurrency = useCallback((c: DisplayCurrency) => {
    setCurrencyState(c);
    setInUAE(c === "AED");
    write(KEYS.currency, c);
    // The cookie is the source of truth the server and the pre-paint script
    // both read, so it must be written before the attribute flips.
    writeCurrencyCookie(c);
    applyCurrencyAttribute(c);
    track("filter_applied", { filters: `currency:${c}` });
  }, []);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...t, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 6000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToCart = useCallback(
    (item: CartItem) => {
      // A new cart: an empty cart page no longer points to the booking paid before (src/lib/paid-booking.ts).
      clearPaidMarker();
      setCart((prev) => {
        const next = prev.some((i) => i.id === item.id)
          ? prev.map((i) => (i.id === item.id ? item : i))
          : [...prev, item];
        write(KEYS.cart, next);
        return next;
      });
      setLockStartedAt((prev) => {
        const started = prev ?? Date.now();
        write(KEYS.lock, started);
        return started;
      });
      track("add_to_cart", {
        activity_slug: item.slug,
        value: item.total.inr,
        currency: "INR",
        selected_date: item.date,
        guest_count: item.pax.adult + item.pax.child + item.pax.infant + item.pax.senior,
      });
    },
    [],
  );

  const removeFromCart = useCallback((id: string) => {
    setCart((prev) => {
      const next = prev.filter((i) => i.id !== id);
      write(KEYS.cart, next);
      if (next.length === 0) {
        write(KEYS.lock, null);
      }
      return next;
    });
  }, []);

  const updateCartItem = useCallback((id: string, patch: Partial<CartItem>) => {
    setCart((prev) => {
      const next = prev.map((i) => (i.id === id ? { ...i, ...patch } : i));
      write(KEYS.cart, next);
      return next;
    });
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
    write(KEYS.cart, []);
    write(KEYS.lock, null);
    setLockStartedAt(null);
  }, []);

  const toggleWishlist = useCallback(
    (slug: string) => {
      setWishlist((prev) => {
        const saved = prev.includes(slug);
        const next = saved ? prev.filter((s) => s !== slug) : [...prev, slug];
        write(KEYS.wishlist, next);
        if (!saved) track("activity_saved", { activity_slug: slug });
        return next;
      });
    },
    [],
  );

  const dismissUndo = useCallback(() => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    undoTimer.current = null;
    setUndo(null);
  }, []);

  const offerUndo = useCallback((o: Omit<UndoOffer, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    // One offer at a time: a new one replaces the offer on screen, whose removal simply stands.
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    setUndo({ ...o, id });
    undoClock.current = { id, endsAt: Date.now() + UNDO_TIMEOUT_MS, remaining: null };
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null;
      setUndo((current) => (current?.id === id ? null : current));
    }, UNDO_TIMEOUT_MS);
  }, []);

  const restoreCartItem = useCallback((item: CartItem, index: number) => {
    setCart((prev) => {
      const next = insertCartItemAt(prev, item, index);
      if (next !== prev) write(KEYS.cart, next);
      return next;
    });
    // Removing the last line wipes the stored lock start but keeps it in memory: write that earlier start
    // back rather than starting a new lock. Only when no start is known at all does the lock start now.
    setLockStartedAt((prev) => {
      const started = prev ?? Date.now();
      write(KEYS.lock, started);
      return started;
    });
  }, []);

  const cartTotalINR = useMemo(() => cart.reduce((s, i) => s + i.total.inr, 0), [cart]);
  const cartTotalAED = useMemo(() => cart.reduce((s, i) => s + i.total.aed, 0), [cart]);

  const priceLockMinutes = useMemo(() => {
    if (!lockStartedAt || cart.length === 0) return null;
    const elapsed = Math.floor((now - lockStartedAt) / 60000);
    return Math.max(0, PRICE_LOCK_MINUTES - elapsed);
  }, [lockStartedAt, cart.length, now]);

  const pauseUndo = useCallback((paused: boolean) => {
    const clock = undoClock.current;
    if (!clock) return;
    if (paused) {
      if (clock.remaining !== null) return; // already held
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
      undoTimer.current = null;
      clock.remaining = Math.max(0, clock.endsAt - Date.now());
      return;
    }
    if (clock.remaining === null) return; // not held
    const { id } = clock;
    const left = clock.remaining;
    clock.remaining = null;
    clock.endsAt = Date.now() + left;
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    // The same clearing rule as offerUndo: only this offer, never a newer one.
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null;
      setUndo((current) => (current?.id === id ? null : current));
    }, left);
  }, []);

  const restoreSaved = useCallback((slug: string, index?: number) => {
    setWishlist((prev) => {
      const next = insertSavedAt(prev, slug, index);
      if (next !== prev) write(KEYS.wishlist, next);
      return next;
    });
  }, []);

  const value: AppState = {
    hydrated,
    restored,
    currency,
    setCurrency,
    inUAE,
    cart,
    addToCart,
    removeFromCart,
    updateCartItem,
    clearCart,
    cartTotalINR,
    cartTotalAED,
    priceLockMinutes,
    wishlist,
    toggleWishlist,
    isSaved: (slug) => wishlist.includes(slug),
    toasts,
    toast,
    dismissToast,
    undo,
    offerUndo,
    dismissUndo,
    pauseUndo,
    restoreCartItem,
    restoreSaved,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The app state, or null outside `<AppProvider>` (components also rendered on their own, e.g. in tests). */
export function useOptionalApp(): AppState | null {
  return useContext(Ctx);
}

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp must be used inside <AppProvider>");
  return ctx;
}
