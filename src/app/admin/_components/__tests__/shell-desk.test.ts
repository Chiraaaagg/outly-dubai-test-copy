import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The one "Desk" item in the console nav: who sees it, and its unread badge. */

const state = vi.hoisted(() => ({ unread: 0, path: "/admin/desk" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {} }), usePathname: () => state.path }));
vi.mock("@/app/admin/_actions/desk", () => ({ deskUnread: vi.fn() }));
vi.mock("@/app/admin/_components/desk/home/unread", () => ({ setDeskUnread: () => {}, useDeskUnread: () => state.unread }));

const { AdminShell } = await import("../shell");
const render = (permissions: string[], deskOn?: boolean) =>
  renderToStaticMarkup(h(AdminShell, { user: { displayName: "Test Agent", email: "agent@example.test", roleLabel: "Agent", permissions, deskOn }, children: "page" }));
const desk = (html: string) => html.match(/<a[^>]*href="\/admin\/desk"[^>]*>.*?<\/a>/g) ?? [];

describe("Desk nav item", () => {
  beforeEach(() => void Object.assign(state, { unread: 0, path: "/admin/desk" }));

  it("shows once, with desk.use and the Desk on", () => {
    expect(desk(render(["desk.use"], true))).toHaveLength(1);
    expect(desk(render(["orders.view_all"], true))).toHaveLength(0);
    expect(desk(render(["desk.use"], false))).toHaveLength(0);
    // The layout did not say: hidden.
    expect(desk(render(["desk.use"]))).toHaveLength(0);
  });

  it("is the current page on every Desk screen", () => {
    for (const path of ["/admin/desk", "/admin/desk/sales", "/admin/desk/some-file"]) {
      state.path = path;
      expect(desk(render(["desk.use"], true))[0], path).toContain('aria-current="page"');
    }
    state.path = "/admin/inquiries";
    expect(desk(render(["desk.use"], true))[0]).not.toContain("aria-current");
  });

  it("carries the unread count in words, and no badge at zero", () => {
    expect(desk(render(["desk.use"], true))[0]).not.toContain("waiting for you");
    state.unread = 3;
    expect(desk(render(["desk.use"], true))[0]).toMatch(/aria-hidden="true">3<\/span><span class="sr-only">, 3 waiting for you</);
    state.unread = 120;
    expect(desk(render(["desk.use"], true))[0]).toContain("99+");
  });
});
