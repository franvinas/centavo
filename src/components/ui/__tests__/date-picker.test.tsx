import { describe, it, expect, vi, afterEach } from "vitest";
import { es } from "react-day-picker/locale";
import {
  render,
  userEvent,
  cleanup,
  waitFor,
} from "@/test-utils/react-testing";
import { Calendar } from "../calendar";
import { DatePicker } from "../date-picker";

afterEach(() => {
  cleanup();
});

describe("DatePicker", () => {
  it("marks the current value, navigates months and returns the picked day as YYYY-MM-DD", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { container, baseElement } = render(
      <DatePicker value="2026-10-10" onChange={onChange} />,
    );

    await user.click(container.querySelector("button")!);

    const grid = () => baseElement.querySelector('[role="grid"]')!;
    // The calendar is code-split and loads when the popover opens.
    await waitFor(() => expect(grid()).not.toBeNull());
    expect(grid().getAttribute("aria-label")).toBe("October 2026");
    const selectedCell = baseElement.querySelector(
      '[role="gridcell"][aria-selected="true"]',
    );
    expect(selectedCell?.getAttribute("data-day")).toBe("2026-10-10");

    await user.click(
      baseElement.querySelector('button[aria-label="Go to the Next Month"]')!,
    );
    expect(grid().getAttribute("aria-label")).toBe("November 2026");

    await user.click(
      baseElement.querySelector('[data-day="2026-11-03"] button')!,
    );
    expect(onChange).toHaveBeenCalledWith("2026-11-03");
  });
});

describe("Calendar", () => {
  it("renders captions and weekdays in Spanish with the es locale", () => {
    const { container } = render(
      <Calendar mode="single" locale={es} month={new Date(2026, 9, 1)} />,
    );

    expect(container.querySelector(".rdp-root")?.getAttribute("lang")).toBe(
      "es",
    );
    expect(
      container.querySelector('[role="grid"]')?.getAttribute("aria-label"),
    ).toBe("octubre 2026");
    const weekdays = Array.from(container.querySelectorAll("thead th")).map(
      (th) => th.textContent,
    );
    expect(weekdays).toEqual(["lu", "ma", "mi", "ju", "vi", "sá", "do"]);
  });

  it("styles range endpoints and the days in between", () => {
    const { container } = render(
      <Calendar
        mode="range"
        month={new Date(2026, 9, 1)}
        selected={{ from: new Date(2026, 9, 5), to: new Date(2026, 9, 8) }}
      />,
    );

    const cell = (day: string) =>
      container.querySelector(`[data-day="${day}"]`)!;
    expect(cell("2026-10-05").className).toContain("day-range-start");
    expect(cell("2026-10-06").getAttribute("aria-selected")).toBe("true");
    expect(cell("2026-10-08").className).toContain("day-range-end");
    expect(cell("2026-10-09").getAttribute("aria-selected")).toBeNull();
  });
});
