// Tag name helpers shared by client components and the zod schemas in
// "@/lib/validations/tag". Kept free of zod so client bundles don't pull it in.

export const MAX_TAG_LENGTH = 30;
export const MAX_TAGS_PER_EXPENSE = 10;

/** Trim, lowercase, drop a leading "#" and collapse inner whitespace. */
export function normalizeTagName(value: string) {
  return value
    .trim()
    .replace(/^#+/, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Split a "a, b; c" string (CSV cells, query params) into raw tag names. */
export function splitTagList(value: string) {
  return value.split(/[,;]/);
}

/** Raw tag names from a list string, without blank or bare "#" entries. */
export function splitTagInput(value: string) {
  return splitTagList(value).filter(
    (item) => item.trim() && item.trim() !== "#",
  );
}

/**
 * Tag filter from a query value: OR semantics, normalized and de-duplicated.
 * Returns undefined for "no filter", including when any name is invalid.
 */
export function parseTagFilter(value: string | string[] | null | undefined) {
  if (value == null) return undefined;
  const joined = Array.isArray(value) ? value.join(",") : value;
  const names = splitTagInput(joined).map(normalizeTagName);
  if (names.some((name) => !name || name.length > MAX_TAG_LENGTH)) {
    return undefined;
  }
  const unique = [...new Set(names)];
  return unique.length > 0 ? unique : undefined;
}
