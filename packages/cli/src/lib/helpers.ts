import fs from "node:fs/promises";
import { createApiClient } from "./api";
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

export async function resolveCategoryId(value: string, baseUrl?: string) {
  const categories = await listCategories(baseUrl);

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
 * fetched at most once per resolver, and only if there is something to map.
 */
export function createTagResolver(baseUrl?: string) {
  let byId: Promise<Map<string, string>> | undefined;

  return async function resolveNames(values: string[]) {
    const items = splitTagValues(values);
    if (items.length === 0) return [];

    byId ??= listTags(baseUrl).then(
      (tags) => new Map(tags.map((tag) => [tag.id, tag.name])),
    );
    const map = await byId;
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
