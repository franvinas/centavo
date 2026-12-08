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
