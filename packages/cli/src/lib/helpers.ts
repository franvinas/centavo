import fs from "node:fs/promises";
import { ApiError, createApiClient } from "./api";
import { confirm, prompt } from "./io";

interface CategoryRecord {
  id: string;
  name: string;
  color?: string;
  icon?: string | null;
  _count?: { expenses: number };
}

export interface TagRecord {
  id: string;
  name: string;
  createdAt?: string;
  expenseCount?: number;
  total?: number;
  currency?: string;
  pendingConversionCount?: number;
}

export interface UserRecord {
  id: string;
  email: string;
  name?: string | null;
  baseCurrency: string;
  locale: string;
  timezone?: string | null;
}

export function getStringOption(
  options: Record<string, unknown>,
  name: string,
) {
  const value = options[name];
  return typeof value === "string" ? value : undefined;
}

export function getNumberOption(
  options: Record<string, unknown>,
  name: string,
) {
  const value = options[name];
  return typeof value === "number" ? value : undefined;
}

export function getBooleanOption(
  options: Record<string, unknown>,
  name: string,
) {
  return options[name] === true;
}

export function getStringArrayOption(
  options: Record<string, unknown>,
  name: string,
) {
  const value = options[name];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }

  if (typeof value === "string") {
    return [value];
  }

  return [];
}

export function requirePositional(
  positionals: string[],
  index: number,
  label: string,
) {
  const value = positionals[index];
  if (!value) {
    throw new Error(`Missing required argument: ${label}`);
  }
  return value;
}

export function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export async function getCurrentUser(baseUrl?: string) {
  const api = await createApiClient({ baseUrl });
  const response = await api.request<{ user: UserRecord }>("/api/user");
  return response.user;
}

export async function listCategories(baseUrl?: string) {
  const api = await createApiClient({ baseUrl });
  const response = await api.request<{ categories: CategoryRecord[] }>(
    "/api/categories",
  );
  return response.categories;
}

/**
 * Whether a value could be a record ID. Centavo IDs are Prisma cuids (25
 * lowercase alphanumerics); names rarely look like that. A value that fails
 * this check can never match an ID, so lookups that only map IDs to names
 * can be skipped for it.
 */
export function looksLikeId(value: string) {
  return /^[a-z0-9]{20,32}$/.test(value.trim());
}

/**
 * Starts resolving a category ID or exact name and returns a runner for the
 * request that needs it. An ID-shaped value is used directly (the server
 * checks ownership), saving the category list round-trip; if the server
 * answers "Category not found" the value is resolved as a name and the
 * request retried, so names that happen to look like IDs still work.
 */
export function categoryRequest(value: string, baseUrl?: string) {
  const speculative = looksLikeId(value);
  const resolved = speculative
    ? Promise.resolve(value)
    : resolveCategoryId(value, baseUrl);
  // Observed when the runner is called; avoid an unhandled rejection before.
  resolved.catch(() => {});

  return async function run<T>(
    request: (categoryId: string) => Promise<T>,
  ): Promise<T> {
    const categoryId = await resolved;
    if (!speculative) return request(categoryId);
    try {
      return await request(categoryId);
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.message !== "Category not found"
      ) {
        throw error;
      }
      const byName = await resolveCategoryId(value, baseUrl);
      if (byName === categoryId) throw error;
      return request(byName);
    }
  };
}

/** Resolves category IDs or names against one shared category list fetch. */
export function createCategoryResolver(baseUrl?: string) {
  let categories: Promise<CategoryRecord[]> | undefined;
  return function resolve(value: string) {
    categories ??= listCategories(baseUrl);
    return resolveCategoryId(value, baseUrl, categories);
  };
}

export async function resolveCategoryId(
  value: string,
  baseUrl?: string,
  categoryList?: Promise<CategoryRecord[]>,
) {
  const categories = await (categoryList ?? listCategories(baseUrl));

  const exactId = categories.find((category) => category.id === value);
  if (exactId) return exactId.id;

  const normalized = value.trim().toLowerCase();
  const exactName = categories.find(
    (category) => category.name.trim().toLowerCase() === normalized,
  );

  if (!exactName) {
    throw new Error(`Category not found: ${value}`);
  }

  return exactName.id;
}

export async function resolveOptionalCategoryId(
  value: string | undefined,
  baseUrl?: string,
) {
  if (!value) return undefined;
  return resolveCategoryId(value, baseUrl);
}

/** Mirror of the server's normalization: trim, drop "#", collapse, lowercase. */
export function normalizeTagName(value: string) {
  return value
    .trim()
    .replace(/^#+/, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Split repeatable and comma-separated tag values ("a,b" or "a; b"). */
export function splitTagValues(values: string[]) {
  return values
    .flatMap((value) => value.split(/[,;]/))
    .map((value) => value.trim())
    .filter((value) => value && value !== "#");
}

export async function listTags(baseUrl?: string) {
  const api = await createApiClient({ baseUrl });
  const response = await api.request<{ tags: TagRecord[] }>("/api/tags");
  return response.tags;
}

/**
 * Turns tag IDs or names into tag names, which is what the API takes. Values
 * matching an existing tag ID become that tag's name; anything else is
 * treated as a name (new names are created on write). The tag list is
 * fetched at most once per resolver, and only if some value could be an ID.
 */
export function createTagResolver(baseUrl?: string) {
  let byId: Promise<Map<string, string>> | undefined;

  return async function resolveNames(values: string[]) {
    const items = splitTagValues(values);
    if (items.length === 0) return [];

    if (items.some(looksLikeId)) {
      byId ??= listTags(baseUrl).then(
        (tags) => new Map(tags.map((tag) => [tag.id, tag.name])),
      );
    }
    const map = byId ? await byId : new Map<string, string>();
    const names = items.map((item) => map.get(item) ?? normalizeTagName(item));
    return [...new Set(names)];
  };
}

export async function resolveTagNames(values: string[], baseUrl?: string) {
  return createTagResolver(baseUrl)(values);
}

/** Resolve one existing tag by ID or exact (normalized) name. */
export async function resolveTag(value: string, baseUrl?: string) {
  const tags = await listTags(baseUrl);
  const exactId = tags.find((tag) => tag.id === value);
  if (exactId) return exactId;

  const normalized = normalizeTagName(value);
  const exactName = tags.find((tag) => tag.name === normalized);
  if (!exactName) throw new Error(`Tag not found: ${value}`);
  return exactName;
}

export function readIdsOption(options: Record<string, unknown>) {
  const ids = getStringOption(options, "ids");
  return ids
    ? ids
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    : undefined;
}

export function buildSelectorPayload(
  options: Record<string, unknown>,
  overrides: { ids?: string[] } = {},
) {
  const selectors: Record<string, unknown> = {};
  const ids = overrides.ids ?? readIdsOption(options);
  if (ids?.length) selectors.ids = ids;

  for (const key of ["search", "from", "to", "before", "after"] as const) {
    const value = getStringOption(options, key);
    if (value) selectors[key] = value;
  }

  // Repeatable --tag; matches expenses carrying any of them. Tag IDs are
  // turned into names by resolveSelectorTags() before the request.
  const tags = splitTagValues(getStringArrayOption(options, "tag"));
  if (tags.length) selectors.tags = tags;

  return selectors;
}

/**
 * Selectors for batch commands with tags turned into names and the category
 * filter resolved; the two lookups run concurrently.
 */
export async function resolveSelectors(
  options: Record<string, unknown>,
  baseUrl: string | undefined,
  overrides: { ids?: string[] } = {},
  resolveNames: (values: string[]) => Promise<string[]> = createTagResolver(
    baseUrl,
  ),
  resolveCategory: (value: string) => Promise<string> = (value) =>
    resolveCategoryId(value, baseUrl),
) {
  const categoryValue = getStringOption(options, "category");
  const [selectors, categoryId] = await Promise.all([
    resolveSelectorTags(
      buildSelectorPayload(options, overrides),
      baseUrl,
      resolveNames,
    ),
    categoryValue ? resolveCategory(categoryValue) : undefined,
  ]);
  if (categoryId) selectors.categoryId = categoryId;
  return selectors;
}

/** Replace tag IDs in a selector payload with tag names. */
export async function resolveSelectorTags(
  selectors: Record<string, unknown>,
  baseUrl?: string,
  resolveNames: (values: string[]) => Promise<string[]> = createTagResolver(
    baseUrl,
  ),
) {
  if (Array.isArray(selectors.tags) && selectors.tags.length > 0) {
    selectors.tags = await resolveNames(selectors.tags as string[]);
  }
  return selectors;
}

export async function maybeConfirm(message: string, skipConfirmation: boolean) {
  if (skipConfirmation) return true;
  return confirm(message);
}

export async function ensureValue(value: string | undefined, message: string) {
  if (value) return value;
  const answer = await prompt(message);
  if (!answer) throw new Error(message.trim());
  return answer;
}

export async function readInputFile(
  filePath: string | undefined,
  fromStdin: boolean,
) {
  if (fromStdin) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  if (!filePath) {
    throw new Error("Provide --file <path> or --stdin");
  }

  return fs.readFile(filePath, "utf8");
}
