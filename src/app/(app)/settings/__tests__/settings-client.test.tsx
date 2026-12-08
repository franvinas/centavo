import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@/test-utils/react-testing";
import { SettingsClient } from "../settings-client";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));
vi.mock("@/lib/actions/user", () => ({ updateUser: vi.fn() }));
vi.mock("@/lib/actions/locale", () => ({ updateLocale: vi.fn() }));
vi.mock("@/lib/actions/tags", () => ({
  renameTag: vi.fn(),
  deleteTag: vi.fn(),
}));

afterEach(cleanup);

const user = {
  name: "Test User",
  email: "test@example.com",
  baseCurrency: "USD",
  locale: "en",
  telegramChatId: null,
};

describe("SettingsClient categories section", () => {
  it("links to the categories screen with the category count", () => {
    const { container } = render(
      <SettingsClient user={user} categoryCount={8} />,
    );
    const section = container.querySelector('[data-slot="categories-section"]');

    expect(section?.querySelector("h2")?.textContent).toBe("Categories");
    const link = section?.querySelector('a[href="/categories"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain("Edit categories");
    expect(link?.textContent).toContain("8 categories");
  });

  it("uses the singular for a single category", () => {
    const { container } = render(
      <SettingsClient user={user} categoryCount={1} />,
    );
    const link = container.querySelector(
      '[data-slot="categories-section"] a[href="/categories"]',
    );

    expect(link?.textContent).toContain("1 category");
  });
});
