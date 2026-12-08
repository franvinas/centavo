import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Testing Library only registers its automatic cleanup when `afterEach` is a
// global, and this config doesn't enable Vitest globals. Without it, every
// rendered tree stays mounted until jsdom is torn down, so any work those
// components scheduled (e.g. next/link's idle-callback prefetch state update)
// can fire after `window` is gone. Unmount after each test so effect cleanups
// cancel that work while the DOM still exists.
afterEach(() => {
  cleanup();
});

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    back: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

// Mock next/cache
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
