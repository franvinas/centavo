import fs from "node:fs/promises";
import { createApiClient } from "../lib/api";
import { parseCsv, stringifyCsv } from "../lib/csv";
import {
  categoryRequest,
  createCategoryResolver,
  createTagResolver,
  formatMoney,
  getBooleanOption,
  getCurrentUser,
  getNumberOption,
  getStringArrayOption,
  getStringOption,
  looksLikeId,
  maybeConfirm,
  readInputFile,
  resolveCategoryId,
  resolveSelectors,
} from "../lib/helpers";
import { printJson, printKeyValue, printTable } from "../lib/output";
import type { CommandSpec, ParsedCommandInput } from "../lib/types";

interface ExpenseRecord {
  id: string;
  amount: number | string;
  currency: string;
  baseAmount: number | string | null;
  baseCurrency?: string;
  conversionPending?: boolean;
  usdAmount?: number | string | null;
  usdExchangeRate?: number | string | null;
  conversionRates?: unknown;
  legacyConversion?: unknown;
  description: string;
  date: string;
  notes?: string | null;
  category?: {
    id: string;
    name: string;
  };
  tags?: Array<{ id: string; name: string }>;
}

const tagFilterOption = {
  name: "tag",
  description:
    "Filter by tag ID or name (repeatable or comma-separated; matches any).",
  type: "string",
  placeholder: "tag",
  multiple: true,
} as const;

function tagNames(expense: ExpenseRecord) {
  return (expense.tags ?? []).map((tag) => tag.name);
}

function toNumber(value: number | string | null | undefined) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return 0;
}

async function previewAndConfirm(
  baseUrl: string | undefined,
  endpoint: string,
  payload: Record<string, unknown>,
  json: boolean,
  yes: boolean,
) {
  const api = await createApiClient({ baseUrl });
  const preview = await api.request<Record<string, unknown>>(endpoint, {
    method: "POST",
    json: { ...payload, preview: true },
  });

  if (json) {
    printJson(preview);
  } else {
    process.stdout.write(
      `Matched ${String(preview.matched ?? 0)} expense(s).\n`,
    );
  }

  return maybeConfirm("Proceed with this change?", yes);
}

async function parseImportItems(
  format: string,
  file: string | undefined,
  fromStdin: boolean,
  tolerateErrors = false,
) {
  const raw = await readInputFile(file, fromStdin);

  if (format === "jsonl") {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          if (tolerateErrors) return null;
          throw new Error(`Invalid JSONL on row ${index + 1}`);
        }
      });
  }

  if (format === "csv") {
    return parseCsv(raw);
  }

  throw new Error(`Unsupported import format: ${format}`);
}

function mapExpenseRow(expense: ExpenseRecord) {
  return {
    id: expense.id,
    date: String(expense.date).slice(0, 10),
    description: expense.description,
    category: expense.category?.name ?? "",
    tags: tagNames(expense).join(", "),
    amount: formatMoney(toNumber(expense.amount), expense.currency),
    baseAmount:
      expense.baseAmount == null ? "pending" : String(expense.baseAmount),
  };
}

function printExpenses(expenses: ExpenseRecord[]) {
  printTable(
    ["ID", "Date", "Description", "Category", "Tags", "Amount", "Base"],
    expenses.map((expense) => {
      const row = mapExpenseRow(expense);
      return [
        row.id,
        row.date,
        row.description,
        row.category,
        row.tags,
        row.amount,
        row.baseAmount,
      ];
    }),
  );
}

type EditPlan =
  | {
      mode: "bulk";
      payload: {
        selectors: Record<string, unknown>;
        data: Record<string, unknown>;
      };
    }
  | { mode: "replace"; id: string; body: Record<string, unknown> };

function uniqueTags(tags: string[]) {
  return [...new Set(tags)];
}

async function buildEditPlan(
  input: ParsedCommandInput,
  baseUrl: string | undefined,
): Promise<EditPlan> {
  const id = input.positionals[0];
  const ids = id ? [id] : undefined;
  const data: Record<string, unknown> = {};
  // Category and tag lookups are independent: start them all, share one
  // fetch per list, and wait once. When a value is given more than once the
  // last one wins, as when they were resolved one after another.
  const resolveTags = createTagResolver(baseUrl);
  const resolveCategory = createCategoryResolver(baseUrl);
  const categoryIds: Array<Promise<string>> = [];
  const replacements: Array<Promise<string[]>> = [];

  if (id && getStringArrayOption(input.options, "tag").length) {
    throw new Error(
      "--tag selects expenses in batch mode. To tag this expense, use --add-tag <tag> (keeps its other tags) or --tags <list> (replaces them).",
    );
  }

  for (const key of [
    "amount",
    "currency",
    "description",
    "date",
    "notes",
  ] as const) {
    const value =
      key === "amount"
        ? getNumberOption(input.options, key)
        : getStringOption(input.options, key);
    if (value !== undefined) data[key] = value;
  }

  const categoryValue = getStringOption(input.options, "category");
  if (ids?.length && categoryValue) {
    categoryIds.push(resolveCategory(categoryValue));
  }

  for (const setValue of getStringArrayOption(input.options, "set")) {
    const separator = setValue.indexOf("=");
    const field = separator === -1 ? "" : setValue.slice(0, separator);
    const rawValue =
      separator === -1 ? undefined : setValue.slice(separator + 1);
    if (!field || rawValue === undefined) {
      throw new Error(`Invalid --set value: ${setValue}`);
    }

    if (field === "category") {
      categoryIds.push(resolveCategory(rawValue));
    } else if (field === "amount") {
      data.amount = Number(rawValue);
    } else if (field === "clear-notes") {
      data.clearNotes = rawValue === "true";
    } else if (field === "tags") {
      replacements.push(resolveTags([rawValue]));
    } else {
      data[field] = rawValue;
    }
  }

  if (getBooleanOption(input.options, "clear-notes")) {
    data.clearNotes = true;
  }

  const tagsOption = getStringOption(input.options, "tags");
  if (tagsOption !== undefined) {
    replacements.push(resolveTags([tagsOption]));
  }

  const [
    addTags,
    removeTags,
    resolvedCategories,
    resolvedReplacements,
    selectors,
  ] = await Promise.all([
    resolveTags(getStringArrayOption(input.options, "add-tag")),
    resolveTags(getStringArrayOption(input.options, "remove-tag")),
    Promise.all(categoryIds),
    Promise.all(replacements),
    resolveSelectors(
      // In single mode --category sets the category; it is not a filter.
      ids?.length ? { ...input.options, category: undefined } : input.options,
      baseUrl,
      ids ? { ids } : {},
      resolveTags,
      resolveCategory,
    ),
  ]);
  if (resolvedCategories.length) data.categoryId = resolvedCategories.at(-1);
  let replaceTags = resolvedReplacements.at(-1);

  if (getBooleanOption(input.options, "clear-tags")) {
    if (replaceTags?.length) {
      throw new Error("Cannot use --clear-tags together with --tags.");
    }
    replaceTags = [];
  }

  if (replaceTags !== undefined) {
    // The bulk endpoint only adds/removes tags; replacing the whole set is a
    // single-expense update.
    if (!id) {
      throw new Error(
        "--tags, --clear-tags and --set tags=... replace the tags of one expense. In batch mode use --add-tag / --remove-tag.",
      );
    }

    const body: Record<string, unknown> = { ...data };
    delete body.clearNotes;
    if (data.clearNotes) body.notes = "";
    body.tags = uniqueTags([
      ...replaceTags.filter((tag) => !removeTags.includes(tag)),
      ...addTags,
    ]);
    return { mode: "replace", id, body };
  }

  if (addTags.length) data.addTags = addTags;
  if (removeTags.length) data.removeTags = removeTags;

  return { mode: "bulk", payload: { selectors, data } };
}

const addCommand: CommandSpec = {
  name: "add",
  summary: "Add an expense.",
  usage: [
    "centavo expense add --amount <amount> --description <text> --category <category>",
  ],
  options: [
    {
      name: "amount",
      description: "Expense amount.",
      type: "number",
      placeholder: "amount",
    },
    {
      name: "currency",
      description: "Original currency code.",
      type: "string",
      placeholder: "code",
    },
    {
      name: "description",
      description: "Expense description.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "category",
      description: "Category ID or exact name.",
      type: "string",
      placeholder: "category",
    },
    {
      name: "date",
      description: "Expense date in YYYY-MM-DD.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "notes",
      description: "Optional notes.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "tag",
      description:
        "Tag ID or name (repeatable or comma-separated). New names create tags.",
      type: "string",
      placeholder: "tag",
      multiple: true,
    },
    {
      name: "tags",
      description: "Comma-separated tag IDs or names (same as --tag).",
      type: "string",
      placeholder: "a,b",
    },
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  examples: [
    "centavo expense add --amount 12.50 --description Coffee --category Food",
    "centavo expense add --amount 80 --description Hotel --category Travel --tag japan-trip --tag reimbursable",
    "centavo expense add --amount 9 --description Taxi --category Transport --tags work,reimbursable",
  ],
  run: async (context, input) => {
    const amount = getNumberOption(input.options, "amount");
    const description = getStringOption(input.options, "description");
    const categoryValue = getStringOption(input.options, "category");

    if (amount === undefined || !description || !categoryValue) {
      throw new Error("--amount, --description, and --category are required.");
    }

    const tagValues = getStringArrayOption(input.options, "tag");
    const tagsOption = getStringOption(input.options, "tags");
    if (tagsOption) tagValues.push(tagsOption);

    // Independent lookups run together; each is skipped when not needed
    // (the user only for a default currency, the tag list only for tag IDs,
    // the category list only for category names).
    const withCategory = categoryRequest(categoryValue, context.baseUrl);
    const currencyOption = getStringOption(input.options, "currency");
    const [tags, currency, api] = await Promise.all([
      createTagResolver(context.baseUrl)(tagValues),
      currencyOption ??
        getCurrentUser(context.baseUrl).then((user) => user.baseCurrency),
      createApiClient({ baseUrl: context.baseUrl }),
    ]);
    const response = await withCategory((categoryId) =>
      api.request<{ expense: ExpenseRecord }>("/api/expenses", {
        method: "POST",
        json: {
          amount,
          currency,
          description,
          categoryId,
          date:
            getStringOption(input.options, "date") ??
            new Date().toISOString().slice(0, 10),
          notes: getStringOption(input.options, "notes"),
          tags,
        },
      }),
    );

    if (getBooleanOption(input.options, "json")) {
      printJson(response.expense);
      return 0;
    }

    const created = tagNames(response.expense);
    process.stdout.write(
      `Created expense ${response.expense.id}.${
        created.length ? ` Tags: ${created.join(", ")}.` : ""
      }\n`,
    );
    return 0;
  },
};

const listCommand: CommandSpec = {
  name: "list",
  summary: "List expenses.",
  usage: [
    "centavo expense list [--search <text>] [--from <date>] [--to <date>] [--tag <tag>]",
  ],
  options: [
    {
      name: "search",
      description: "Search descriptions.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "category",
      description: "Filter by category ID or exact name.",
      type: "string",
      placeholder: "category",
    },
    {
      name: "from",
      description: "Filter from date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "to",
      description: "Filter to date.",
      type: "string",
      placeholder: "date",
    },
    tagFilterOption,
    {
      name: "page",
      description: "Page number.",
      type: "number",
      placeholder: "n",
    },
    {
      name: "limit",
      description: "Page size.",
      type: "number",
      placeholder: "n",
    },
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  examples: [
    "centavo expense list --tag japan-trip",
    "centavo expense list --tag work --tag reimbursable --from 2026-01-01 --json",
  ],
  run: async (context, input) => {
    const categoryValue = getStringOption(input.options, "category");
    const [api, tags] = await Promise.all([
      createApiClient({ baseUrl: context.baseUrl }),
      createTagResolver(context.baseUrl)(
        getStringArrayOption(input.options, "tag"),
      ),
    ]);

    const fetchExpenses = (categoryId: string | undefined) => {
      const search = new URLSearchParams();
      for (const key of ["search", "from", "to"] as const) {
        const value = getStringOption(input.options, key);
        if (value) search.set(key, value);
      }
      if (categoryId) search.set("categoryId", categoryId);
      if (tags.length) search.set("tags", tags.join(","));
      const page = getNumberOption(input.options, "page");
      const limit = getNumberOption(input.options, "limit");
      if (page !== undefined) search.set("page", String(page));
      if (limit !== undefined) search.set("limit", String(limit));

      return api.request<{
        expenses: ExpenseRecord[];
        total: number;
        page: number;
        totalPages: number;
        totalAmount?: number;
        pendingConversionCount?: number;
        baseCurrency?: string;
      }>(`/api/expenses?${search.toString()}`, {
        method: "GET",
      });
    };

    let response;
    if (!categoryValue) {
      response = await fetchExpenses(undefined);
    } else if (looksLikeId(categoryValue)) {
      // Likely an ID: list with it while confirming it against the user's
      // categories, and only re-query if it turns out to be a name.
      const [categoryId, speculative] = await Promise.all([
        resolveCategoryId(categoryValue, context.baseUrl),
        fetchExpenses(categoryValue),
      ]);
      response =
        categoryId === categoryValue
          ? speculative
          : await fetchExpenses(categoryId);
    } else {
      response = await fetchExpenses(
        await resolveCategoryId(categoryValue, context.baseUrl),
      );
    }

    if (getBooleanOption(input.options, "json")) {
      printJson(response);
      return 0;
    }

    process.stdout.write(`Found ${response.total} expense(s).\n`);
    if (response.totalAmount !== undefined) {
      // Every expense carries the display currency; only ask for the user
      // when an older server sent neither it nor any rows.
      const baseCurrency =
        response.baseCurrency ??
        response.expenses[0]?.baseCurrency ??
        (await getCurrentUser(context.baseUrl)).baseCurrency;
      const pending = response.pendingConversionCount ?? 0;
      process.stdout.write(
        `Total: ${formatMoney(response.totalAmount, baseCurrency)}${
          pending ? ` (${pending} pending conversion)` : ""
        }\n`,
      );
    }
    printExpenses(response.expenses);
    return 0;
  },
};

const showCommand: CommandSpec = {
  name: "show",
  summary: "Show one expense.",
  usage: ["centavo expense show <expense-id> [--json]"],
  options: [
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  run: async (context, input) => {
    const id = input.positionals[0];
    if (!id) throw new Error("Expense ID is required.");

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<{ expense: ExpenseRecord }>(
      `/api/expenses/${id}`,
    );

    if (getBooleanOption(input.options, "json")) {
      printJson(response.expense);
      return 0;
    }

    printKeyValue([
      ["id", response.expense.id],
      ["date", String(response.expense.date).slice(0, 10)],
      ["description", response.expense.description],
      ["category", response.expense.category?.name ?? ""],
      ["tags", tagNames(response.expense).join(", ")],
      [
        "amount",
        formatMoney(
          toNumber(response.expense.amount),
          response.expense.currency,
        ),
      ],
      [
        "baseAmount",
        response.expense.baseAmount == null
          ? "pending"
          : String(response.expense.baseAmount),
      ],
      ["notes", response.expense.notes ?? ""],
    ]);
    return 0;
  },
};

const editCommand: CommandSpec = {
  name: "edit",
  summary: "Edit one expense or many matching expenses.",
  usage: [
    "centavo expense edit <expense-id> [--amount <amount>] [--description <text>]",
    "centavo expense edit <expense-id> --add-tag <tag> [--remove-tag <tag>]",
    "centavo expense edit <expense-id> --tags <tag1,tag2> | --clear-tags",
    "centavo expense edit --search <text> --set notes=updated [--preview]",
    "centavo expense edit --tag <tag> --add-tag <tag> [--preview]",
  ],
  options: [
    {
      name: "ids",
      description: "Comma-separated explicit expense IDs.",
      type: "string",
      placeholder: "id1,id2",
    },
    {
      name: "search",
      description: "Select expenses by description search.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "category",
      description:
        "In batch mode, select by category ID or exact name. With a positional ID, update the category.",
      type: "string",
      placeholder: "category",
    },
    {
      name: "from",
      description: "Select expenses from this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "to",
      description: "Select expenses through this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "before",
      description: "Select expenses before this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "after",
      description: "Select expenses after this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "amount",
      description: "Set the amount for a single target.",
      type: "number",
      placeholder: "amount",
    },
    {
      name: "currency",
      description: "Set the currency for a single target.",
      type: "string",
      placeholder: "code",
    },
    {
      name: "description",
      description: "Set the description for a single target.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "date",
      description: "Set the date for a single target.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "notes",
      description: "Set notes for a single target.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "clear-notes",
      description: "Clear notes on matched expenses.",
      type: "boolean",
    },
    tagFilterOption,
    {
      name: "add-tag",
      description:
        "Add a tag ID or name, keeping existing tags (repeatable or comma-separated).",
      type: "string",
      placeholder: "tag",
      multiple: true,
    },
    {
      name: "remove-tag",
      description:
        "Remove a tag ID or name, keeping the others (repeatable or comma-separated).",
      type: "string",
      placeholder: "tag",
      multiple: true,
    },
    {
      name: "tags",
      description:
        "Replace all tags of a single target with this comma-separated list.",
      type: "string",
      placeholder: "a,b",
    },
    {
      name: "clear-tags",
      description: "Remove every tag from a single target.",
      type: "boolean",
    },
    {
      name: "set",
      description:
        "Set a field for batch mode, for example notes=work or category=Food.",
      type: "string",
      placeholder: "field=value",
      multiple: true,
    },
    {
      name: "preview",
      description: "Preview matches without applying changes.",
      type: "boolean",
    },
    {
      name: "yes",
      description: "Skip the confirmation prompt.",
      type: "boolean",
    },
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  examples: [
    "centavo expense edit exp_123 --amount 14.50",
    "centavo expense edit --search Uber --set notes='work trip' --preview",
    "centavo expense edit exp_123 --add-tag reimbursable",
    "centavo expense edit exp_123 --add-tag work --remove-tag personal",
    "centavo expense edit exp_123 --tags japan-trip,reimbursable",
    "centavo expense edit --search Hotel --from 2026-03-01 --add-tag japan-trip",
    "centavo expense edit --tag old-trip --add-tag japan-trip --remove-tag old-trip --yes",
  ],
  notes: [
    "In batch mode, --category selects matching expenses. Use --set category=<value> to change the category.",
    "--add-tag / --remove-tag only touch the named tags; notes, category and other tags are kept.",
    "--tag selects expenses (batch mode). --tags, --clear-tags and --set tags=a,b replace all tags of one expense.",
    "Tags accept an ID or a name; names are case-insensitive and a leading # is ignored.",
  ],
  run: async (context, input) => {
    const plan = await buildEditPlan(input, context.baseUrl);
    const preview = getBooleanOption(input.options, "preview");
    const yes = getBooleanOption(input.options, "yes");
    const json = getBooleanOption(input.options, "json");

    if (plan.mode === "replace") {
      const api = await createApiClient({ baseUrl: context.baseUrl });
      if (preview) {
        const current = await api.request<{ expense: ExpenseRecord }>(
          `/api/expenses/${plan.id}`,
        );
        if (json) {
          printJson({
            preview: true,
            matched: 1,
            changes: plan.body,
            items: [current.expense],
          });
        } else {
          process.stdout.write(
            `Matched 1 expense(s). Tags: ${
              tagNames(current.expense).join(", ") || "(none)"
            } -> ${(plan.body.tags as string[]).join(", ") || "(none)"}\n`,
          );
        }
        return 0;
      }

      const response = await api.request<{ expense: ExpenseRecord }>(
        `/api/expenses/${plan.id}`,
        { method: "PUT", json: plan.body },
      );
      if (json) {
        printJson({
          preview: false,
          matched: 1,
          changed: 1,
          items: [response.expense],
        });
        return 0;
      }
      process.stdout.write(
        `Updated 1 expense(s). Tags: ${
          tagNames(response.expense).join(", ") || "(none)"
        }\n`,
      );
      return 0;
    }

    const { payload } = plan;
    if (Object.keys(payload.data).length === 0) {
      throw new Error("Provide at least one update field.");
    }

    if (!preview && !yes && !input.positionals[0]) {
      const confirmed = await previewAndConfirm(
        context.baseUrl,
        "/api/expenses/bulk-update",
        payload,
        json,
        false,
      );
      if (!confirmed) return 0;
    }

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<Record<string, unknown>>(
      "/api/expenses/bulk-update",
      {
        method: "POST",
        json: {
          ...payload,
          preview,
        },
      },
    );

    if (json) {
      printJson(response);
      return 0;
    }

    const items = (response.items as ExpenseRecord[] | undefined) ?? [];
    const touchesTags = Boolean(
      payload.data.addTags || payload.data.removeTags,
    );
    process.stdout.write(
      preview
        ? `Matched ${String(response.matched ?? 0)} expense(s).\n`
        : `Updated ${String(response.changed ?? 0)} expense(s).${
            touchesTags && items.length === 1
              ? ` Tags: ${tagNames(items[0]).join(", ") || "(none)"}`
              : ""
          }\n`,
    );
    return 0;
  },
};

const deleteCommand: CommandSpec = {
  name: "delete",
  summary: "Delete one expense or many matching expenses.",
  usage: [
    "centavo expense delete <expense-id>",
    "centavo expense delete --search <text> [--preview] [--yes]",
  ],
  options: [
    {
      name: "ids",
      description: "Comma-separated explicit expense IDs.",
      type: "string",
      placeholder: "id1,id2",
    },
    {
      name: "search",
      description: "Select expenses by description search.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "category",
      description: "Select expenses by category ID or exact name.",
      type: "string",
      placeholder: "category",
    },
    {
      name: "from",
      description: "Select expenses from this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "to",
      description: "Select expenses through this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "before",
      description: "Select expenses before this date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "after",
      description: "Select expenses after this date.",
      type: "string",
      placeholder: "date",
    },
    tagFilterOption,
    {
      name: "preview",
      description: "Preview matches without deleting.",
      type: "boolean",
    },
    {
      name: "yes",
      description: "Skip the confirmation prompt.",
      type: "boolean",
    },
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  examples: [
    "centavo expense delete exp_123",
    "centavo expense delete --search test --preview",
  ],
  run: async (context, input) => {
    const ids = input.positionals[0] ? [input.positionals[0]] : undefined;
    const selectors = await resolveSelectors(
      input.options,
      context.baseUrl,
      ids ? { ids } : {},
    );

    const preview = getBooleanOption(input.options, "preview");
    const yes = getBooleanOption(input.options, "yes");
    const json = getBooleanOption(input.options, "json");

    if (!preview && !yes) {
      const confirmed = await previewAndConfirm(
        context.baseUrl,
        "/api/expenses/bulk-delete",
        { selectors },
        json,
        yes,
      );
      if (!confirmed) return 0;
    }

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<Record<string, unknown>>(
      "/api/expenses/bulk-delete",
      {
        method: "POST",
        json: {
          selectors,
          preview,
        },
      },
    );

    if (json) {
      printJson(response);
      return 0;
    }

    process.stdout.write(
      preview
        ? `Matched ${String(response.matched ?? 0)} expense(s).\n`
        : `Deleted ${String(response.changed ?? 0)} expense(s).\n`,
    );
    return 0;
  },
};

const exportCommand: CommandSpec = {
  name: "export",
  summary: "Export expenses in CSV, JSON, or JSONL format.",
  usage: ["centavo expense export [--format csv|json|jsonl] [--output <path>]"],
  options: [
    {
      name: "search",
      description: "Filter by description search.",
      type: "string",
      placeholder: "text",
    },
    {
      name: "category",
      description: "Filter by category ID or exact name.",
      type: "string",
      placeholder: "category",
    },
    {
      name: "from",
      description: "Filter from date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "to",
      description: "Filter to date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "before",
      description: "Filter before date.",
      type: "string",
      placeholder: "date",
    },
    {
      name: "after",
      description: "Filter after date.",
      type: "string",
      placeholder: "date",
    },
    tagFilterOption,
    {
      name: "format",
      description: "Output format.",
      type: "string",
      placeholder: "csv|json|jsonl",
    },
    {
      name: "output",
      description: "Write to a file instead of stdout.",
      type: "string",
      placeholder: "path",
    },
  ],
  run: async (context, input) => {
    const format = getStringOption(input.options, "format") ?? "json";
    const selectors = await resolveSelectors(input.options, context.baseUrl);

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(selectors)) {
      if (key === "tags" && Array.isArray(value)) {
        search.set("tags", value.join(","));
      } else if (Array.isArray(value)) {
        for (const item of value) search.append("id", String(item));
      } else {
        search.set(key, String(value));
      }
    }

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<{ expenses: ExpenseRecord[] }>(
      `/api/expenses/export?${search.toString()}`,
      { method: "GET" },
    );

    const rows = response.expenses.map((expense) => ({
      id: expense.id,
      amount: expense.amount,
      currency: expense.currency,
      baseAmount: expense.baseAmount,
      usdAmount: expense.usdAmount,
      usdExchangeRate: expense.usdExchangeRate,
      conversionRates: JSON.stringify(expense.conversionRates ?? null),
      legacyConversion: JSON.stringify(expense.legacyConversion ?? null),
      description: expense.description,
      category: expense.category?.name ?? "",
      categoryId: expense.category?.id ?? "",
      date: String(expense.date).slice(0, 10),
      notes: expense.notes ?? "",
      tags: tagNames(expense).join("; "),
    }));

    let output = "";
    if (format === "csv") {
      output = stringifyCsv(rows);
    } else if (format === "jsonl") {
      output = rows.map((row) => JSON.stringify(row)).join("\n");
    } else {
      output = JSON.stringify(rows, null, 2);
    }

    const outputPath = getStringOption(input.options, "output");
    if (outputPath) {
      await fs.writeFile(outputPath, output + (format === "json" ? "\n" : ""));
      process.stdout.write(
        `Exported ${rows.length} expense(s) to ${outputPath}.\n`,
      );
      return 0;
    }

    process.stdout.write(output + "\n");
    return 0;
  },
};

const importCommand: CommandSpec = {
  name: "import",
  summary: "Import expenses from CSV or JSONL.",
  usage: [
    "centavo expense import --file <path> --format csv",
    "cat expenses.jsonl | centavo expense import --stdin --format jsonl",
  ],
  options: [
    {
      name: "file",
      description: "Path to the input file.",
      type: "string",
      placeholder: "path",
    },
    {
      name: "stdin",
      description: "Read import data from standard input.",
      type: "boolean",
    },
    {
      name: "format",
      description: "Input format.",
      type: "string",
      placeholder: "csv|jsonl",
    },
    {
      name: "dry-run",
      description: "Validate import rows without creating expenses.",
      type: "boolean",
    },
    {
      name: "continue-on-error",
      description: "Create valid rows even if some rows fail.",
      type: "boolean",
    },
    {
      name: "json",
      description: "Print machine-readable JSON output.",
      type: "boolean",
    },
  ],
  examples: [
    "centavo expense import --file expenses.csv --format csv",
    "centavo expense import --stdin --format jsonl --dry-run",
  ],
  run: async (context, input) => {
    const format = getStringOption(input.options, "format") ?? "csv";
    const filePath = getStringOption(input.options, "file");
    const fromStdin = getBooleanOption(input.options, "stdin");
    const continueOnError = getBooleanOption(
      input.options,
      "continue-on-error",
    );
    const dryRun = getBooleanOption(input.options, "dry-run");
    const rows = await parseImportItems(
      format,
      filePath,
      fromStdin,
      continueOnError || dryRun,
    );
    const categories = await createApiClient({ baseUrl: context.baseUrl }).then(
      (api) =>
        api.request<{ categories: Array<{ id: string; name: string }> }>(
          "/api/categories",
        ),
    );
    const categoryNameMap = new Map(
      categories.categories.map((category) => [
        category.name.trim().toLowerCase(),
        category.id,
      ]),
    );
    const categoryIdSet = new Set(
      categories.categories.map((category) => category.id),
    );

    const items = rows.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        return value;
      const row = value as Record<string, unknown>;
      const categoryValue = row.categoryId || row.category;
      const normalizedCategory =
        typeof categoryValue === "string"
          ? categoryValue.trim().toLowerCase()
          : "";
      const categoryId =
        typeof categoryValue === "string" && categoryIdSet.has(categoryValue)
          ? categoryValue
          : categoryNameMap.get(normalizedCategory);

      return {
        amount: Number(row.amount),
        currency: String(row.currency ?? ""),
        description: String(row.description ?? ""),
        categoryId: categoryId ?? "",
        date: String(row.date ?? ""),
        notes:
          row.notes === undefined || row.notes === ""
            ? undefined
            : String(row.notes),
        // "a; b" in CSV, an array or string in JSONL. The API normalizes it.
        tags:
          row.tags === undefined || row.tags === null || row.tags === ""
            ? undefined
            : row.tags,
      };
    });

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<Record<string, unknown>>(
      "/api/expenses/import",
      {
        method: "POST",
        json: {
          items,
          dryRun,
          continueOnError,
        },
      },
    );

    if (getBooleanOption(input.options, "json")) {
      printJson(response);
      return 0;
    }

    process.stdout.write(
      getBooleanOption(input.options, "dry-run")
        ? `Validated ${items.length} row(s).\n`
        : `Imported ${String(response.created ?? 0)} expense(s).\n`,
    );
    const errors =
      (response.errors as
        Array<{ index: number; message: string }> | undefined) ?? [];
    if (errors.length > 0) {
      process.stdout.write(`Errors: ${errors.length}\n`);
      for (const error of errors) {
        process.stdout.write(`  row ${error.index + 1}: ${error.message}\n`);
      }
    }
    return 0;
  },
};

export const expenseCommand: CommandSpec = {
  name: "expense",
  summary: "Manage expenses.",
  usage: [
    "centavo expense add --amount <amount> --description <text> --category <category>",
    "centavo expense list",
    "centavo expense show <expense-id>",
    "centavo expense edit <expense-id>",
    "centavo expense delete <expense-id>",
    "centavo expense import --file <path> --format csv",
    "centavo expense export --format csv",
  ],
  subcommands: [
    addCommand,
    listCommand,
    showCommand,
    editCommand,
    deleteCommand,
    importCommand,
    exportCommand,
  ],
};
