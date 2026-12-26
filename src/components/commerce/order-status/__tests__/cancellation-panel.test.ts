import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CancellationView } from "@/lib/customer-status";

/**
 * The cancellation panel's states and presses, doc 32 included. There is no DOM here: `press` calls the panel with
 * its own `useState` cells, runs a button's handler and draws it again. Synthetic values only.
 */

const hooks = vi.hoisted(() => ({ cells: null as unknown[] | null, refs: [] as { current: unknown }[], at: 0, refAt: 0, effects: [] as (() => void | (() => void))[] }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState: (first: unknown) => {
      const { cells } = hooks;
      if (!cells) return react.useState(first);
      const i = hooks.at++;
      if (!(i in cells)) cells[i] = first;
      return [cells[i], (next: unknown) => void (cells[i] = next)];
    },
    useRef: (first: unknown) => (hooks.cells ? (hooks.refs[hooks.refAt++] ??= { current: first }) : react.useRef(first)),
    useEffect: (run: () => void, deps?: unknown[]) => (hooks.cells ? void hooks.effects.push(run) : react.useEffect(run, deps)),
    useId: () => (hooks.cells ? "panel" : react.useId()),
  };
});
const api = vi.hoisted(() => ({ requestCancellation: vi.fn() }));
vi.mock("@/lib/api/order-status", async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

const { CancellationPanel } = await import("../cancellation-panel");

const PARTIAL: CancellationView = { kind: "partial", percent: 75, refundMinor: "17175", currency: "AED", untilUtc: "2030-01-13T06:00:00.000Z" };
const HALF: CancellationView = { kind: "partial", percent: 50, refundMinor: "11450", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z" };
const FULL: CancellationView = { kind: "eligible", refundMinor: "22900", currency: "AED", untilUtc: "2030-01-12T06:00:00.000Z" };
const requested = (over: Partial<Extract<CancellationView, { kind: "requested" }>> = {}): CancellationView => ({
  kind: "requested",
  status: "requested",
  requestKind: "supported",
  requestedAt: "2030-01-13T05:00:00.000Z",
  updatedAt: "2030-01-13T05:00:00.000Z",
  ...over,
});

const onChanged = vi.fn();
const props = (view: CancellationView) => ({ reference: "OUT-123455", orderItemId: "item-1", view, itemTitle: "Dhow cruise dinner", onChanged });
const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

function draw(view: CancellationView): ReactElement {
  hooks.cells ??= [];
  hooks.at = 0;
  hooks.refAt = 0;
  hooks.effects = [];
  return CancellationPanel(props(view)) as ReactElement;
}

/** The drawn panel as HTML, with its children on React's own hooks. */
function htmlOf(view: CancellationView): string {
  const tree = draw(view);
  const { cells } = hooks;
  hooks.cells = null;
  try {
    return renderToStaticMarkup(tree);
  } finally {
    hooks.cells = cells;
  }
}

function textOf(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

type Pressable = ReactElement<{ children?: ReactNode; onClick?: () => void }>;
function buttons(node: ReactNode): Pressable[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return [];
  return [...(node.props.onClick ? [node as Pressable] : []), ...buttons(node.props.children)];
}

async function press(view: CancellationView, label: string) {
  const button = buttons(draw(view)).find((b) => textOf(b.props.children) === label);
  if (!button) throw new Error(`no button "${label}"`);
  button.props.onClick?.();
  await new Promise((done) => setTimeout(done, 0));
}

beforeEach(() => {
  hooks.cells = [];
  hooks.refs = [];
  onChanged.mockReset();
  api.requestCancellation.mockReset();
});
afterEach(() => {
  hooks.cells = null;
});

describe("CancellationPanel: a partial refund step (doc 32)", () => {
  it("says the percent, the amount, the deadline and that our team and the operator come first", () => {
    const html = htmlOf(PARTIAL);
    expect(plain(html)).toContain(
      "You can ask to cancel this booking. The operator's terms give up to 75% back, AED 171.75, if you ask before Sun 13 Jan 2030, 10:00 Dubai time (06:00 UTC). Our team asks the operator to cancel. You get back the share the operator returns to us, which can be less, or nothing.",
    );
    expect(html).toContain('<time dateTime="2030-01-13T06:00:00.000Z"');
    expect(plain(html)).toContain("Ask to cancel, up to 75% back");
    expect(html).not.toMatch(/[–—]/);
  });

  it("asks once more with the name, percent, amount, the wait and that it cannot be undone", async () => {
    await press(PARTIAL, "Ask to cancel, up to 75% back");
    const html = htmlOf(PARTIAL);
    expect(html).toContain('role="group" aria-labelledby="panel-confirm" aria-describedby="panel-note"');
    expect(html).toMatch(/<p id="panel-confirm" tabindex="-1"/);
    expect(plain(html)).toContain("Ask to cancel Dhow cruise dinner? You get back what the operator returns to us: at most 75%, AED 171.75.");
    expect(plain(html)).toContain("Your refund waits until the operator confirms the cancellation and what it returns. If it returns nothing, there is no refund. You cannot undo this request.");
    expect(api.requestCancellation).not.toHaveBeenCalled();
    await press(PARTIAL, "Keep my booking");
    expect(plain(htmlOf(PARTIAL))).not.toContain("Yes, ask to cancel");
  });

  it("sends the percent it showed: the step's for a partial, 100 for a full refund, none for a request to our team", async () => {
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "requested" });
    await press(PARTIAL, "Ask to cancel, up to 75% back");
    await press(PARTIAL, "Yes, ask to cancel");
    expect(api.requestCancellation).toHaveBeenLastCalledWith("OUT-123455", "item-1", "cancel", 75);
    // Each one is a panel of its own.
    hooks.cells = [];
    await press(FULL, "Cancel this booking");
    await press(FULL, "Yes, cancel this booking");
    expect(api.requestCancellation).toHaveBeenLastCalledWith("OUT-123455", "item-1", "cancel", 100);
    hooks.cells = [];
    await press({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true }, "Ask our team");
    expect(api.requestCancellation).toHaveBeenLastCalledWith("OUT-123455", "item-1", "exception", undefined);
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it("step_passed: says so, refreshes, keeps focus in the panel, and the next ask sends the new percent", async () => {
    const changed = "The refund for this booking has just changed. Check the new amount and ask again.";
    api.requestCancellation.mockResolvedValueOnce({ kind: "not_eligible", reason: "step_passed" });
    draw(PARTIAL);
    const focus = vi.fn();
    hooks.refs[0]!.current = { focus };
    await press(PARTIAL, "Ask to cancel, up to 75% back");
    await press(PARTIAL, "Yes, ask to cancel");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);

    const html = htmlOf(HALF);
    expect(html).toMatch(new RegExp(`<div role="alert"[^>]*>${changed.replace(/\./g, "\\.")}</div>`));
    expect(html).toMatch(/^<div tabindex="-1"/);
    expect(plain(html)).toContain("up to 50% back, AED 114.50");
    // Nothing left to ask for: "ask again" would be wrong, the reason stands alone.
    expect(plain(htmlOf({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: false }))).not.toContain(changed);

    api.requestCancellation.mockResolvedValueOnce({ kind: "accepted", status: "requested" });
    await press(HALF, "Ask to cancel, up to 50% back");
    await press(HALF, "Yes, ask to cancel");
    expect(api.requestCancellation).toHaveBeenLastCalledWith("OUT-123455", "item-1", "cancel", 50);
    expect(htmlOf(HALF)).not.toContain(changed);
  });
});

describe("CancellationPanel: between the press and the refreshed status", () => {
  const send = async () => {
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "requested" });
    await press(PARTIAL, "Ask to cancel, up to 75% back");
    await press(PARTIAL, "Yes, ask to cancel");
  };

  it("never offers the old button again, also when an older answer arrives first", async () => {
    await send();
    for (const view of [PARTIAL, { ...PARTIAL }]) {
      expect(buttons(draw(view))).toHaveLength(0);
      const html = plain(htmlOf(view));
      expect(html).toContain("We have your request. This page is updating.");
      expect(html).not.toContain("75% back");
    }
    const after = plain(htmlOf(requested({ partial: { percent: 75, refundMinor: "17175", currency: "AED", upTo: true } })));
    expect(after).toContain("at most 75%, AED 171.75.");
    expect(after).not.toContain("This page is updating");
  });

  it("moves focus to the sent line", async () => {
    await send();
    draw(PARTIAL);
    const focus = vi.fn();
    for (const ref of hooks.refs) if (ref.current === null) ref.current = { focus };
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      for (const run of hooks.effects) run();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("a refresh that failed: asks once more by itself, then says so and leaves a button", async () => {
    await send();
    onChanged.mockReset();
    draw(PARTIAL);
    const timers: (() => void)[] = [];
    vi.stubGlobal("window", { setTimeout: (run: () => void) => timers.push(run), clearTimeout: () => {} });
    try {
      for (const run of hooks.effects) run();
      expect(timers).toHaveLength(1);
      timers[0]!();
      expect(onChanged).toHaveBeenCalledTimes(1);
      const html = plain(htmlOf(PARTIAL));
      expect(html).toContain("We have your request, but this page hasn't updated yet. You don't need to ask again.");
      expect(html).not.toContain("Ask to cancel");
      draw(PARTIAL);
      for (const run of hooks.effects) run();
      expect(timers).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
    await press(PARTIAL, "Check again");
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(api.requestCancellation).toHaveBeenCalledTimes(1);
  });

  it("the status that takes \"Check again\" away gets the focus, unless the person moved on", async () => {
    for (const movedOn of [false, true]) {
      hooks.cells = [];
      hooks.refs = [];
      await send();
      hooks.cells![3] = true; // late: the button shows
      await press(PARTIAL, "Check again");
      draw(requested());
      const focus = vi.fn();
      for (const ref of hooks.refs) if (ref.current === null) ref.current = { focus };
      const body = {};
      vi.stubGlobal("document", { body, activeElement: movedOn ? {} : body });
      vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
      try {
        for (const run of hooks.effects) run();
      } finally {
        vi.unstubAllGlobals();
      }
      expect(focus).toHaveBeenCalledTimes(movedOn ? 0 : 1);
    }
  });

  it("asking our team after a refusal waits for the new request in the same way", async () => {
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "exception_open" });
    const refused = requested({ status: "refused" });
    await press(refused, "Ask our team");
    expect(buttons(draw(refused))).toHaveLength(0);
    expect(plain(htmlOf(requested({ status: "exception_open", requestKind: "exception", requestedAt: "2030-01-13T05:30:00.000Z" })))).toContain("Our team has your request and is looking at it.");
  });
});

describe("CancellationPanel: from the press to the answer", () => {
  /** Runs the effects of the last draw and answers how often each empty ref got the focus. */
  function focused(view: CancellationView): number {
    draw(view);
    const focus = vi.fn();
    for (const ref of hooks.refs) if (ref.current === null) ref.current = { focus };
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      for (const run of hooks.effects) run();
    } finally {
      vi.unstubAllGlobals();
    }
    return focus.mock.calls.length;
  }

  it("one line takes the focus and no button is left, for a cancel, a step and a request to our team", async () => {
    const pastDeadline: CancellationView = { kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true };
    for (const [view, labels, line] of [
      [FULL, ["Cancel this booking", "Yes, cancel this booking"], "Sending your cancellation…"],
      [PARTIAL, ["Ask to cancel, up to 75% back", "Yes, ask to cancel"], "Sending your request…"],
      [pastDeadline, ["Ask our team"], "Sending your request…"],
      [requested({ status: "refused" }), ["Ask our team"], "Sending your request…"],
    ] as const) {
      hooks.cells = [];
      hooks.refs = [];
      let answer = (_: unknown) => {};
      api.requestCancellation.mockReturnValue(new Promise((done) => (answer = done)));
      for (const label of labels) await press(view, label);
      const html = htmlOf(view);
      expect(plain(html), line).toBe(line);
      expect(html).toMatch(/<p tabindex="-1" aria-live="polite"/);
      expect(buttons(draw(view))).toHaveLength(0);
      expect(focused(view)).toBe(1);
      // The answer changes the words of the same line, so the focus has nowhere to go.
      answer({ kind: "accepted", status: "requested" });
      await new Promise((done) => setTimeout(done, 0));
      expect(plain(htmlOf(view))).toBe("We have your request. This page is updating.");
    }
  });

  it("a call that failed brings the question back, with the focus on it", async () => {
    api.requestCancellation.mockRejectedValue(new Error("offline"));
    await press(FULL, "Cancel this booking");
    await press(FULL, "Yes, cancel this booking");
    expect(plain(htmlOf(FULL))).toContain("Nothing has changed on your booking.");
    expect(buttons(draw(FULL)).map((b) => textOf(b.props.children))).toEqual(["Yes, cancel this booking", "Keep my booking"]);
    expect(focused(FULL)).toBe(1);
  });

  it("a press without a question to go back to: the focus goes to the panel", async () => {
    const pastDeadline: CancellationView = { kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true };
    for (const fail of [() => api.requestCancellation.mockRejectedValue(new Error("offline")), () => api.requestCancellation.mockResolvedValue({ kind: "not_found" })]) {
      hooks.cells = [];
      hooks.refs = [];
      fail();
      draw(pastDeadline);
      const focus = vi.fn();
      hooks.refs[0]!.current = { focus };
      await press(pastDeadline, "Ask our team");
      expect(focus).toHaveBeenCalledTimes(1);
    }
  });
});

describe("CancellationPanel: a refused late press", () => {
  const TEXT = "The free cancellation deadline for this booking has passed, so it cannot be cancelled for a refund online.";
  const late = async (view: CancellationView = FULL) => {
    api.requestCancellation.mockResolvedValueOnce({ kind: "not_eligible", reason: "past_deadline" });
    await press(view, "Cancel this booking");
    await press(view, "Yes, cancel this booking");
  };

  it("the old offer and its button are gone while the page still shows the old status", async () => {
    await late();
    for (const view of [FULL, { ...FULL }]) {
      expect(plain(htmlOf(view))).toBe(TEXT);
      expect(buttons(draw(view))).toHaveLength(0);
    }
    // Another offer is the new status.
    expect(plain(htmlOf(PARTIAL))).toContain("Ask to cancel, up to 75% back");
  });

  it("the reason is said once when the new status gives the same one, and our team can still be asked", async () => {
    await late();
    const html = htmlOf({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true });
    expect(plain(html).split(TEXT)).toHaveLength(2);
    expect(html).toMatch(/<div role="alert"/);
    expect(plain(html)).toContain("Ask our team");
    // Another reason is news.
    expect(plain(htmlOf({ kind: "not_eligible", reason: "activity_started", exceptionAllowed: false })).length).toBeGreaterThan(TEXT.length);
    // Without a press the panel says it itself.
    hooks.cells = [];
    expect(plain(htmlOf({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: false }))).toBe(TEXT);
  });

  it("an offer that comes back after another status is a new one: its button is there and the old reason is gone", async () => {
    const asked = requested({ status: "exception_open", requestKind: "exception" });
    const closed: CancellationView = { kind: "not_eligible", reason: "payment_not_refundable", exceptionAllowed: true };
    for (const between of [asked, closed]) {
      for (const back of [FULL, { ...FULL, askedAt: "2030-01-11T05:00:00.000Z" }]) {
        hooks.cells = [];
        await late();
        expect(htmlOf(between)).toContain('role="alert"');
        // React draws again at once when a state changes while drawing.
        draw(back);
        const html = htmlOf(back);
        expect(html).not.toContain('role="alert"');
        expect(buttons(draw(back)).map((b) => textOf(b.props.children))).toEqual(["Cancel this booking"]);
        // For good: the same status as before brings nothing back.
        expect(htmlOf(between)).not.toContain('role="alert"');
      }
    }
  });

  it("another offer right after the refusal stands without the old reason", async () => {
    await late();
    draw(PARTIAL);
    expect(htmlOf(PARTIAL)).not.toContain('role="alert"');
    expect(buttons(draw(PARTIAL))).toHaveLength(1);
  });

  it("a refused question to our team is forgotten when a cancel is offered", async () => {
    const closed: CancellationView = { kind: "not_eligible", reason: "payment_not_refundable", exceptionAllowed: true };
    api.requestCancellation.mockResolvedValueOnce({ kind: "not_eligible", reason: "payment_not_refundable" });
    await press(closed, "Ask our team");
    expect(htmlOf(closed)).toContain('role="alert"');
    draw(FULL);
    expect(htmlOf(FULL)).not.toContain('role="alert"');
    expect(buttons(draw(FULL))).toHaveLength(1);
  });

  it("an amount that changed keeps its offer: the client is asked to try again", async () => {
    api.requestCancellation.mockResolvedValueOnce({ kind: "not_eligible", reason: "step_passed" });
    await press(FULL, "Cancel this booking");
    await press(FULL, "Yes, cancel this booking");
    expect(buttons(draw(FULL))).toHaveLength(1);
  });
});

describe("CancellationPanel: a client who asked our team and can still cancel for free", () => {
  const ASKED: CancellationView = { ...FULL, askedAt: "2030-01-11T05:00:00.000Z" };

  it("says that our team has the request, and still offers the cancel", async () => {
    const html = plain(htmlOf(ASKED));
    expect(html).toContain("Our team has your request and is looking at it.");
    expect(html).toContain("Request sent on Fri 11 Jan 2030, 09:00 Dubai time (05:00 UTC).");
    expect(html).toContain("You can cancel this booking for a refund of AED 229.00 until");
    expect(plain(htmlOf(FULL))).not.toContain("Our team has your request");
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "cancelling" });
    await press(ASKED, "Cancel this booking");
    await press(ASKED, "Yes, cancel this booking");
    expect(api.requestCancellation).toHaveBeenLastCalledWith("OUT-123455", "item-1", "cancel", 100);
    expect(plain(htmlOf(ASKED))).toContain("We have your request. This page is updating.");
    expect(plain(htmlOf(requested({ status: "cancelling" })))).not.toContain("This page is updating");
  });

  it("a question just sent does not leave the panel waiting, also when our team ended it before the page refreshed", async () => {
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "exception_open" });
    await press({ kind: "not_eligible", reason: "payment_not_refundable", exceptionAllowed: true }, "Ask our team");
    expect(plain(htmlOf(ASKED))).toContain("Our team has your request");
    expect(buttons(draw(ASKED))).toHaveLength(1);
    for (const offer of [FULL, PARTIAL]) {
      expect(plain(htmlOf(offer))).not.toContain("This page is updating");
      expect(buttons(draw(offer))).toHaveLength(1);
    }
  });

  it("a cancel just sent keeps waiting while an older answer still shows the offer, with or without the question", async () => {
    api.requestCancellation.mockResolvedValue({ kind: "accepted", status: "cancelling" });
    await press(FULL, "Cancel this booking");
    await press(FULL, "Yes, cancel this booking");
    for (const view of [FULL, ASKED]) {
      expect(buttons(draw(view))).toHaveLength(0);
      expect(plain(htmlOf(view))).toContain("We have your request. This page is updating.");
    }
  });

  it("pressed just after the free time: says that it was not cancelled and why, beside the open question", async () => {
    api.requestCancellation.mockResolvedValueOnce({ kind: "not_eligible", reason: "past_deadline" });
    await press(ASKED, "Cancel this booking");
    await press(ASKED, "Yes, cancel this booking");
    expect(onChanged).toHaveBeenCalledTimes(1);
    const html = htmlOf(requested({ status: "exception_open", requestKind: "exception", requestedAt: "2030-01-11T05:00:00.000Z" }));
    expect(html).toMatch(/<div role="alert"[^>]*>The free cancellation deadline for this booking has passed, so it cannot be cancelled for a refund online\.<\/div>/);
    expect(plain(html)).toContain("Our team has your request and is looking at it.");
    expect(plain(html)).not.toContain("This page is updating");
  });
});

describe("CancellationPanel: the other states", () => {
  it("every line that takes the focus clears the sticky header, also at 200% zoom", () => {
    for (const html of [htmlOf(FULL), htmlOf(requested({ status: "cancelling" }))]) {
      for (const tag of html.match(/<[^>]*tabindex="-1"[^>]*>/gi) ?? []) expect(tag).toContain("scroll-mt-(--header-offset)");
    }
    expect(htmlOf(requested({ status: "cancelling" })).match(/tabindex="-1"/gi)).toHaveLength(2);
  });

  it("a full refund reads as before", async () => {
    expect(plain(htmlOf(FULL))).toContain(
      "You can cancel this booking for a refund of AED 229.00 until Sat 12 Jan 2030, 10:00 Dubai time (06:00 UTC). The operator is asked to cancel first, and the refund starts once they confirm it.",
    );
    await press(FULL, "Cancel this booking");
    const html = htmlOf(FULL);
    expect(plain(html)).toContain("Cancel Dhow cruise dinner? You will get AED 229.00 back once the operator confirms the cancellation.");
    expect(html).not.toContain("aria-describedby=\"panel-note\"");
  });

  it("shows a partial request's progress, with the amount as a price", () => {
    const html = renderToStaticMarkup(createElement(CancellationPanel, props(requested({ partial: { percent: 75, refundMinor: "17175", currency: "AED", upTo: true } }))));
    expect(plain(html)).toContain("We have your request. Our team is handling the cancellation with the operator. You get back what the operator returns to us, at most 75%, AED 171.75.");
    expect(html).toContain('class="aed-amount"');
  });

  it("a refused partial request: the booking stands and our team can be asked", () => {
    const html = plain(htmlOf(requested({ status: "refused", partial: { percent: 75, refundMinor: "17175", currency: "AED", upTo: true } })));
    expect(html).toContain("The operator did not accept the cancellation, so your booking stands.");
    expect(html).toContain("Ask our team");
  });

  it("cancelled with nothing returned: says there is no refund, and never that the booking stands", () => {
    const html = plain(htmlOf(requested({ status: "refused", noRefund: true, partial: { percent: 0, refundMinor: "0", currency: "AED", upTo: false } })));
    expect(html).toContain("The operator has cancelled this booking and returned nothing to us, so no refund is due for it.");
    expect(html).not.toMatch(/Ask our team|stands/);
  });
});
