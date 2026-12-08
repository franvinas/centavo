import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test-utils/react-testing";
import { MobileNav } from "@/components/layout/mobile-nav";

const navigation = vi.hoisted(() => ({ pathname: "/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

describe("MobileNav", () => {
  beforeEach(() => {
    navigation.pathname = "/dashboard";
  });

  it("shows two tabs on each side of the add button, without Categories", () => {
    const { container } = render(<MobileNav />);
    const row = container.querySelector("nav > div");
    const [left, fab, right] = Array.from(row?.children ?? []);

    const hrefs = (el: Element | undefined) =>
      Array.from(el?.querySelectorAll("a") ?? []).map((a) =>
        a.getAttribute("href"),
      );
    expect(hrefs(left)).toEqual(["/dashboard", "/expenses"]);
    expect(hrefs(fab)).toEqual(["/expenses/new"]);
    expect(hrefs(right)).toEqual(["/analytics", "/settings"]);
    expect(container.querySelector('a[href="/categories"]')).toBeNull();
  });

  it("gives every tab the same share of the bar", () => {
    const { container } = render(<MobileNav />);
    const row = container.querySelector("nav > div");
    const [left, , right] = Array.from(row?.children ?? []);

    // Both side groups grow equally and each holds the same number of tabs,
    // which also grow equally, so all four tabs end up the same width.
    expect(left.className).toContain("flex-1");
    expect(right.className).toContain("flex-1");
    expect(left.children).toHaveLength(right.children.length);
    for (const tab of [...left.children, ...right.children]) {
      expect(tab.className).toContain("flex-1");
    }
  });

  it("keeps Settings active on /categories, which is reached from Settings", () => {
    navigation.pathname = "/categories";
    const { container } = render(<MobileNav />);

    const active = container.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute("href")).toBe("/settings");
  });

  it("includes an Expenses tab linking to the expense list", () => {
    const { container } = render(<MobileNav />);
    const link = container.querySelector('a[href="/expenses"]');

    expect(link).not.toBeNull();
    expect(link?.textContent).toBe("Expenses");
  });

  it("marks the Expenses tab active on /expenses", () => {
    navigation.pathname = "/expenses";
    const { container } = render(<MobileNav />);

    const active = container.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute("href")).toBe("/expenses");
  });

  it("marks only Home active on the dashboard", () => {
    const { container } = render(<MobileNav />);

    const active = container.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute("href")).toBe("/dashboard");
  });

  it("hides on full-screen expense form routes", () => {
    navigation.pathname = "/expenses/new";
    const { container } = render(<MobileNav />);

    expect(container.querySelector("nav")).toBeNull();
  });
});
