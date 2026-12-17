import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  fireEvent,
  userEvent,
  waitFor,
  cleanup,
} from "@/test-utils/react-testing";
import { SwipeableExpenseCard } from "../swipeable-expense-card";
import { createMockExpense } from "@/test-utils/factories";
import { mockMobileViewport } from "@/test-utils/viewport";

const mockDeleteExpense = vi.fn();
vi.mock("@/lib/actions/expenses", () => ({
  deleteExpense: (...args: unknown[]) => mockDeleteExpense(...args),
}));

const mockRouter = {
  push: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
};
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Browser APIs the vaul drawer needs but jsdom lacks
beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  // The delete confirmation tests exercise the phone bottom sheet.
  mockMobileViewport();
  const originalGetComputedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    const style = originalGetComputedStyle(el, pseudo);
    return {
      ...style,
      transform: style.transform || "none",
      getPropertyValue: (prop: string) => {
        if (prop === "transform") return style.transform || "none";
        return style.getPropertyValue(prop);
      },
    } as CSSStyleDeclaration;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function swipeAndConfirmDelete() {
  const expense = createMockExpense({ id: "exp-1" });
  const utils = render(<SwipeableExpenseCard expense={expense} />);
  const card = utils.container.querySelector<HTMLElement>(
    '[style*="translateX"]',
  )!;

  fireEvent.touchStart(card, { touches: [{ clientX: 300, clientY: 20 }] });
  fireEvent.touchMove(card, { touches: [{ clientX: 280, clientY: 20 }] });
  fireEvent.touchMove(card, { touches: [{ clientX: 180, clientY: 20 }] });
  fireEvent.touchEnd(card);
  expect(card.style.transform).toBe("translateX(-100px)");

  const user = userEvent.setup();
  await user.click(
    utils.container.querySelector('button[aria-label="Delete Expense"]')!,
  );
  const confirmButton = Array.from(
    utils.baseElement.querySelectorAll('[data-slot="drawer-content"] button'),
  ).find((b) => b.textContent === "Delete")!;
  await user.click(confirmButton);

  return { ...utils, card };
}

describe("SwipeableExpenseCard", () => {
  it("hides the card right away and deletes without an extra refresh", async () => {
    mockDeleteExpense.mockResolvedValueOnce(undefined);
    const { container } = await swipeAndConfirmDelete();

    expect(mockDeleteExpense).toHaveBeenCalledWith("exp-1");
    await waitFor(() =>
      expect(container.querySelector('[style*="translateX"]')).toBeNull(),
    );
    // The server action revalidates the page; a refresh would re-render twice.
    expect(mockRouter.refresh).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("snaps the card back and shows an inline error when delete fails", async () => {
    mockDeleteExpense.mockRejectedValueOnce(new Error("private details"));
    const { container, baseElement } = await swipeAndConfirmDelete();

    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')).toHaveTextContent(
        "Unable to delete the expense. Try again.",
      ),
    );
    // The optimistically hidden card comes back, snapped closed.
    expect(
      container.querySelector<HTMLElement>('[style*="translateX"]')!.style
        .transform,
    ).toBe("translateX(0px)");
    expect(mockRouter.refresh).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent("private details");
    await waitFor(() =>
      expect(
        baseElement.querySelector('[data-slot="drawer-content"]'),
      ).toBeNull(),
    );
  });
});
