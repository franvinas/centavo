import { vi } from "vitest";

/**
 * Pin `window.matchMedia` to a phone-sized viewport, so components that
 * switch layout on a media query (e.g. DeleteConfirmDrawer's bottom sheet vs.
 * desktop dialog) render their mobile variant. jsdom >= 31.2 implements
 * matchMedia against its default 1024px-wide window, which otherwise matches
 * every `min-width` breakpoint we use. Call from `beforeEach`; pair with
 * `vi.restoreAllMocks()` in `afterEach`.
 */
export function mockMobileViewport() {
  const matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as MediaQueryList;

  if (typeof window.matchMedia === "function") {
    vi.spyOn(window, "matchMedia").mockImplementation(matchMedia);
  } else {
    window.matchMedia = vi.fn(matchMedia);
  }
}
