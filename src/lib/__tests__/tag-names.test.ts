import { describe, expect, it } from "vitest";
import { parseTagFilter } from "@/lib/tag-names";
import { tagFilterSchema } from "@/lib/validations/tag";

// The zod-free filter parser must agree with the schema the API validates
// with, so client and server read a ?tags= value the same way.
function viaSchema(value: string | string[] | null | undefined) {
  if (value == null) return undefined;
  const parsed = tagFilterSchema.safeParse(
    Array.isArray(value) ? value.join(",") : value,
  );
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

describe("parseTagFilter", () => {
  const cases: Array<string | string[] | null | undefined> = [
    undefined,
    null,
    "",
    " , ; ",
    "#",
    "##",
    "Trip,#work; home",
    ["Trip", "trip", "  Japan   2026 "],
    "a".repeat(30),
    "a".repeat(31) + ",ok",
    ["#Work", "#"],
    "ñandú,ÑANDÚ",
  ];

  it.each(cases.map((value) => [JSON.stringify(value), value]))(
    "matches the zod schema for %s",
    (_label, value) => {
      expect(parseTagFilter(value)).toEqual(viaSchema(value));
    },
  );

  it("normalizes and de-duplicates", () => {
    expect(parseTagFilter("Trip,#work; trip")).toEqual(["trip", "work"]);
  });
});
