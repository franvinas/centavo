import { z } from "zod/v4";

import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_EXPENSE,
  normalizeTagName,
  splitTagInput,
} from "@/lib/tag-names";

export {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_EXPENSE,
  normalizeTagName,
  parseTagFilter,
  splitTagList,
} from "@/lib/tag-names";

export const tagNameSchema = z
  .string()
  .transform(normalizeTagName)
  .pipe(
    z
      .string()
      .min(1, "Tag name is required")
      .max(MAX_TAG_LENGTH, `Tags must be under ${MAX_TAG_LENGTH} characters`),
  );

function toTagArray(value: unknown) {
  return typeof value === "string" ? splitTagInput(value) : value;
}

/**
 * Tag list accepted on expenses: an array or a "a, b; c" string.
 * Normalized and de-duplicated, preserving the first-seen order.
 */
export const tagListSchema = z.preprocess(
  toTagArray,
  z
    .array(tagNameSchema)
    .transform((tags) => [...new Set(tags)])
    .pipe(
      z
        .array(z.string())
        .max(
          MAX_TAGS_PER_EXPENSE,
          `An expense can have at most ${MAX_TAGS_PER_EXPENSE} tags`,
        ),
    ),
);

/** Tag filter: OR semantics, empty means "no filter". */
export const tagFilterSchema = z.preprocess(
  toTagArray,
  z.array(tagNameSchema).transform((tags) => [...new Set(tags)]),
);

export const renameTagSchema = z.object({ name: tagNameSchema });

export type RenameTagInput = z.infer<typeof renameTagSchema>;
