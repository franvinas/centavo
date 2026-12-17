import { getExpenseDb } from "@/lib/expense-db";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  createExpenseSchema,
  updateExpenseSchema,
  type CreateExpenseInput,
  type UpdateExpenseInput,
} from "@/lib/validations/expense";
import { buildValuation } from "./valuation";
import {
  anyTagWhere,
  expenseTagsInclude,
  flattenExpenseTags,
  resolveTagIds,
} from "./tags";
import {
  presentExpense,
  readConversionRates,
  type ConversionRates,
} from "@/lib/expense-valuation";
import { CURRENCIES } from "@/lib/constants";
import { mapWithConcurrency } from "@/lib/async";
import {
  type ExpenseSelectorInput,
  bulkExpenseDeleteSchema,
  bulkExpenseUpdateSchema,
  importExpensesSchema,
} from "@/lib/validations/expense-bulk";

type DbClient = typeof prisma | Prisma.TransactionClient;

const expenseInclude = { category: true, tags: expenseTagsInclude } as const;
const expenseOrderBy = [
  { date: "desc" as const },
  { createdAt: "desc" as const },
];

function present<T extends Parameters<typeof flattenExpenseTags>[0]>(
  expense: T & Parameters<typeof presentExpense>[0],
  baseCurrency: string,
) {
  return presentExpense(flattenExpenseTags(expense), baseCurrency);
}

function buildExpenseWhere(
  userId: string,
  selectors: ExpenseSelectorInput = {},
): Record<string, unknown> {
  const where: Record<string, unknown> = { userId };

  if (selectors.ids?.length) {
    where.id = { in: selectors.ids };
  }

  if (selectors.search) {
    where.description = {
      contains: selectors.search,
      mode: "insensitive",
    };
  }

  if (selectors.categoryId) {
    where.categoryId = selectors.categoryId;
  }

  if (selectors.tags?.length) {
    where.tags = anyTagWhere(selectors.tags, userId);
  }

  const date: Record<string, Date> = {};
  if (selectors.from) date.gte = new Date(selectors.from);
  if (selectors.to) date.lte = new Date(selectors.to);
  if (selectors.after) date.gt = new Date(selectors.after);
  if (selectors.before) date.lt = new Date(selectors.before);
  if (Object.keys(date).length > 0) where.date = date;

  return where;
}

async function ensureCategoryBelongsToUser(
  db: DbClient,
  userId: string,
  categoryId: string,
) {
  const category = await db.category.findFirst({
    where: { id: categoryId, userId },
    select: { id: true },
  });

  if (!category) {
    throw new Error("Category not found");
  }
}

async function getUserBaseCurrency(db: DbClient, userId: string) {
  const dbUser = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });

  return dbUser?.baseCurrency ?? "USD";
}

async function findOwnedCategoryIds(
  db: DbClient,
  userId: string,
  categoryIds: string[],
) {
  const unique = [...new Set(categoryIds)];
  if (unique.length === 0) return new Set<string>();
  const categories = await db.category.findMany({
    where: { userId, id: { in: unique } },
    select: { id: true },
  });
  return new Set(categories.map((category) => category.id));
}

// Concurrent quote lookups per request; the rate module dedupes same-date
// fetches, so this only bounds how many distinct dates hit upstream at once.
const VALUATION_CONCURRENCY = 6;
// Fallback quotes (weekends, not-yet-published days) are final after this.
const SETTLED_QUOTE_DAYS = 7;

/**
 * A complete rate snapshot already stored on one of the user's expenses for
 * the same date, so creating another expense for that day needs no upstream
 * HTTP call. Recent snapshots are reused only when every quote is that day's
 * own quote; a fallback quote could still be superseded by a later publish.
 */
async function findStoredRates(
  db: DbClient,
  userId: string,
  date: string,
): Promise<ConversionRates | null> {
  const settledBefore = new Date(Date.now() - SETTLED_QUOTE_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const rows = await db.expense.findMany({
    where: { userId, date: new Date(date) },
    select: { conversionRates: true },
    orderBy: { createdAt: "desc" },
    take: 3,
  });
  for (const row of rows ?? []) {
    const rates = readConversionRates(row.conversionRates);
    if (
      CURRENCIES.every(
        (currency) =>
          rates[currency] &&
          (date < settledBefore || rates[currency].date === date),
      )
    ) {
      return rates;
    }
  }
  return null;
}

async function resolveValuation(
  db: DbClient,
  userId: string,
  amount: number,
  currency: string,
  date: string,
  storedRates?: Promise<ConversionRates | null>,
) {
  const stored = await (storedRates ??
    findStoredRates(db, userId, date).catch(() => null));
  return buildValuation(
    amount,
    currency,
    date,
    stored ? { conversionRates: stored } : undefined,
  );
}

/** Resolves valuations for many rows, sharing one stored-rate lookup per date. */
async function resolveValuations(
  userId: string,
  items: Array<{ amount: number; currency: string; date: string }>,
) {
  const storedByDate = new Map<string, Promise<ConversionRates | null>>();
  return mapWithConcurrency(items, VALUATION_CONCURRENCY, (item) => {
    let stored = storedByDate.get(item.date);
    if (!stored) {
      stored = findStoredRates(prisma, userId, item.date).catch(() => null);
      storedByDate.set(item.date, stored);
    }
    return resolveValuation(
      prisma,
      userId,
      item.amount,
      item.currency,
      item.date,
      stored,
    );
  });
}

async function resolveTagIdMap(db: DbClient, userId: string, names: string[]) {
  const unique = [...new Set(names)];
  const ids = await resolveTagIds(db, userId, unique);
  return new Map(unique.map((name, index) => [name, ids[index]]));
}

/** Insert a validated expense whose category and valuation are resolved. */
function insertExpense(
  db: DbClient,
  userId: string,
  input: CreateExpenseInput,
  valuation: Awaited<ReturnType<typeof buildValuation>>,
  tagIdsByName: Map<string, string>,
) {
  const tagIds = [...new Set(input.tags ?? [])].map((name) =>
    tagIdsByName.get(name)!,
  );
  return db.expense.create({
    data: {
      userId,
      amount: input.amount,
      currency: input.currency,
      ...valuation,
      description: input.description,
      categoryId: input.categoryId,
      date: new Date(input.date),
      notes: input.notes || null,
      tags: { create: tagIds.map((tagId) => ({ tagId })) },
    },
    include: expenseInclude,
  });
}

async function createExpenseWithClient(
  db: DbClient,
  userId: string,
  input: CreateExpenseInput,
  preparedValuation?: Awaited<ReturnType<typeof buildValuation>>,
) {
  // The ownership check and the quote lookup are independent; tags are only
  // created once the category is known to be valid.
  const [, valuation] = await Promise.all([
    ensureCategoryBelongsToUser(db, userId, input.categoryId),
    preparedValuation ??
      resolveValuation(db, userId, input.amount, input.currency, input.date),
  ]);
  const tagIds = await resolveTagIds(db, userId, input.tags ?? []);

  return db.expense.create({
    data: {
      userId,
      amount: input.amount,
      currency: input.currency,
      ...valuation,
      description: input.description,
      categoryId: input.categoryId,
      date: new Date(input.date),
      notes: input.notes || null,
      tags: { create: tagIds.map((tagId) => ({ tagId })) },
    },
    include: expenseInclude,
  });
}

const existingExpenseSelect = {
  id: true,
  amount: true,
  currency: true,
  date: true,
  updatedAt: true,
  usdAmount: true,
  usdExchangeRate: true,
  conversionRates: true,
} as const;

type ExistingExpense = {
  amount: unknown;
  currency: string;
  date: Date;
  usdAmount?: unknown;
  usdExchangeRate?: unknown;
  conversionRates?: unknown;
};

/** Scalar column changes for one expense; no ownership checks or tags. */
async function buildScalarUpdate(
  db: DbClient,
  userId: string,
  existing: ExistingExpense,
  input: UpdateExpenseInput,
) {
  const updateData: Record<string, unknown> = {};
  if (input.description !== undefined)
    updateData.description = input.description;
  if (input.date !== undefined) updateData.date = new Date(input.date);
  if (input.notes !== undefined) updateData.notes = input.notes || null;
  if (input.categoryId !== undefined) updateData.categoryId = input.categoryId;

  const amount = input.amount ?? Number(existing.amount);
  const currency = input.currency ?? existing.currency;
  const existingDate = existing.date.toISOString().slice(0, 10);
  const date = input.date ?? existingDate;
  const quoteChanged = currency !== existing.currency || date !== existingDate;
  if (
    quoteChanged ||
    (input.amount !== undefined && amount !== Number(existing.amount))
  ) {
    Object.assign(
      updateData,
      quoteChanged
        ? await resolveValuation(db, userId, amount, currency, date)
        : await buildValuation(amount, currency, date, existing),
    );
    updateData.amount = amount;
    updateData.currency = currency;
  }

  return updateData;
}

async function buildExpenseUpdateData(
  db: DbClient,
  userId: string,
  expenseId: string,
  input: UpdateExpenseInput,
) {
  const existing = await db.expense.findFirst({
    where: { id: expenseId, userId },
    select: existingExpenseSelect,
  });
  if (!existing) throw new Error("Expense not found");

  const [, updateData] = await Promise.all([
    input.categoryId !== undefined
      ? ensureCategoryBelongsToUser(db, userId, input.categoryId)
      : null,
    buildScalarUpdate(db, userId, existing, input),
  ]);

  if (input.tags !== undefined) {
    const tagIds = await resolveTagIds(db, userId, input.tags);
    updateData.tags = {
      deleteMany: {},
      create: tagIds.map((tagId) => ({ tagId })),
    };
  }

  return { updateData, updatedAt: existing.updatedAt };
}

export async function createExpenseForUser(
  userId: string,
  input: CreateExpenseInput,
) {
  const parsed = createExpenseSchema.parse(input);
  const db = getExpenseDb();
  const [expense, baseCurrency] = await Promise.all([
    createExpenseWithClient(db, userId, parsed),
    getUserBaseCurrency(db, userId),
  ]);
  return present(expense, baseCurrency);
}

export async function updateExpenseForUser(
  userId: string,
  expenseId: string,
  input: UpdateExpenseInput,
) {
  const parsed = updateExpenseSchema.parse(input);
  const db = getExpenseDb();
  const [{ updateData, updatedAt }, baseCurrency] = await Promise.all([
    buildExpenseUpdateData(db, userId, expenseId, parsed),
    getUserBaseCurrency(db, userId),
  ]);

  const expense = await db.expense.update({
    where: { id: expenseId, userId, updatedAt },
    data: updateData,
    include: expenseInclude,
  });
  return present(expense, baseCurrency);
}

export async function deleteExpenseForUser(userId: string, expenseId: string) {
  // One scoped statement: checks ownership and deletes in a single round-trip.
  const { count } = await getExpenseDb().expense.deleteMany({
    where: { id: expenseId, userId },
  });
  if (count === 0) throw new Error("Expense not found");
  return { success: true };
}

export async function listExpensesForUser(
  userId: string,
  selectors: ExpenseSelectorInput = {},
) {
  const [expenses, currency] = await Promise.all([
    prisma.expense.findMany({
      where: buildExpenseWhere(userId, selectors),
      include: expenseInclude,
      orderBy: expenseOrderBy,
    }),
    getUserBaseCurrency(getExpenseDb(), userId),
  ]);
  return expenses.map((expense) => present(expense, currency));
}

export async function bulkUpdateExpensesForUser(
  userId: string,
  input: {
    selectors: ExpenseSelectorInput;
    preview?: boolean;
    data: UpdateExpenseInput & {
      clearNotes?: boolean;
      addTags?: string[];
      removeTags?: string[];
    };
  },
) {
  const parsed = bulkExpenseUpdateSchema.parse(input);

  if (parsed.preview) {
    const expenses = await listExpensesForUser(userId, parsed.selectors);
    return {
      preview: true,
      matched: expenses.length,
      changes: parsed.data,
      items: expenses,
    };
  }

  const rows = await prisma.expense.findMany({
    where: buildExpenseWhere(userId, parsed.selectors),
    select: existingExpenseSelect,
    orderBy: expenseOrderBy,
  });
  if (rows.length === 0) {
    return { preview: false, matched: 0, changed: 0, items: [] };
  }

  const changes: UpdateExpenseInput = {
    amount: parsed.data.amount,
    currency: parsed.data.currency,
    description: parsed.data.description,
    categoryId: parsed.data.categoryId,
    date: parsed.data.date,
    notes: parsed.data.clearNotes ? "" : parsed.data.notes,
  };
  // Without amount/currency/date changes every row gets the same columns, so
  // one guarded UPDATE replaces a statement per row.
  const uniform =
    changes.amount === undefined &&
    changes.currency === undefined &&
    changes.date === undefined;

  // Check ownership once and resolve external quotes before opening a
  // database transaction.
  const [, baseCurrency, updates] = await Promise.all([
    changes.categoryId !== undefined
      ? ensureCategoryBelongsToUser(prisma, userId, changes.categoryId)
      : null,
    getUserBaseCurrency(prisma, userId),
    uniform
      ? buildScalarUpdate(prisma, userId, rows[0], changes).then((data) =>
          rows.map(() => data),
        )
      : mapWithConcurrency(rows, VALUATION_CONCURRENCY, (row) =>
          buildScalarUpdate(prisma, userId, row, changes),
        ),
  ]);
  if (parsed.data.clearNotes) for (const data of updates) data.notes = null;

  const ids = rows.map((row) => row.id);
  const { addTags = [], removeTags = [] } = parsed.data;
  const updatedExpenses = await prisma.$transaction(async (tx) => {
    const [addTagIds, removeTagIds] = await Promise.all([
      resolveTagIds(tx, userId, addTags),
      // Nested deleteMany only takes scalar filters, so resolve ids first.
      removeTags.length
        ? tx.tag
            .findMany({
              where: { userId, name: { in: removeTags } },
              select: { id: true },
            })
            .then((tags) => tags.map((tag) => tag.id))
        : [],
    ]);

    // updatedAt guards against concurrent edits, as the per-row path does.
    if (uniform) {
      const { count } = await tx.expense.updateMany({
        where: {
          userId,
          OR: rows.map((row) => ({ id: row.id, updatedAt: row.updatedAt })),
        },
        data: updates[0],
      });
      if (count !== rows.length) {
        throw new Error("Expenses changed while updating; please retry");
      }
    } else {
      for (const [index, row] of rows.entries()) {
        await tx.expense.update({
          where: { id: row.id, userId, updatedAt: row.updatedAt },
          data: updates[index],
          select: { id: true },
        });
      }
    }

    if (removeTagIds.length) {
      await tx.expenseTag.deleteMany({
        where: { expenseId: { in: ids }, tagId: { in: removeTagIds } },
      });
    }
    if (addTagIds.length) {
      await tx.expenseTag.createMany({
        data: ids.flatMap((expenseId) =>
          addTagIds.map((tagId) => ({ expenseId, tagId })),
        ),
        skipDuplicates: true,
      });
    }

    const updated = await tx.expense.findMany({
      where: { userId, id: { in: ids } },
      include: expenseInclude,
    });
    const byId = new Map(updated.map((expense) => [expense.id, expense]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  });

  return {
    preview: false,
    matched: rows.length,
    changed: updatedExpenses.length,
    items: updatedExpenses.map((expense) => present(expense, baseCurrency)),
  };
}

export async function bulkDeleteExpensesForUser(
  userId: string,
  input: {
    selectors: ExpenseSelectorInput;
    preview?: boolean;
  },
) {
  const parsed = bulkExpenseDeleteSchema.parse(input);
  const expenses = await listExpensesForUser(userId, parsed.selectors);

  if (parsed.preview) {
    return {
      preview: true,
      matched: expenses.length,
      items: expenses,
    };
  }

  const ids = expenses.map((expense) => expense.id);

  if (ids.length > 0) {
    await prisma.expense.deleteMany({
      where: {
        userId,
        id: { in: ids },
      },
    });
  }

  return {
    preview: false,
    matched: expenses.length,
    changed: ids.length,
    ids,
  };
}

export async function importExpensesForUser(
  userId: string,
  input: {
    items: unknown[];
    continueOnError?: boolean;
    dryRun?: boolean;
  },
) {
  const parsed = importExpensesSchema.parse(input);
  const errors: Array<{ index: number; message: string }> = [];

  const validItems: Array<{ index: number; input: CreateExpenseInput }> = [];
  for (const [index, item] of parsed.items.entries()) {
    const result = createExpenseSchema.safeParse(item);
    if (result.success) validItems.push({ index, input: result.data });
    else
      errors.push({
        index,
        message: result.error.issues[0]?.message ?? "Invalid expense",
      });
  }
  // Strict imports validate every row before making any database changes.
  if (errors.length && !parsed.continueOnError && !parsed.dryRun) {
    throw new Error(`Row ${errors[0].index + 1}: ${errors[0].message}`);
  }
  // One ownership query for every category referenced by the import.
  const ownedCategories = await findOwnedCategoryIds(
    prisma,
    userId,
    validItems.map(({ input }) => input.categoryId),
  );
  const categoryErrors = validItems
    .filter(({ input }) => !ownedCategories.has(input.categoryId))
    .map(({ index }) => ({ index, message: "Category not found" }));

  if (parsed.dryRun) {
    errors.push(...categoryErrors);
    return {
      preview: true,
      created: 0,
      items: [],
      errors: errors.sort((a, b) => a.index - b.index),
    };
  }

  if (!parsed.continueOnError) {
    if (categoryErrors.length) throw new Error("Category not found");
    const [valuations, displayCurrency] = await Promise.all([
      resolveValuations(
        userId,
        validItems.map(({ input }) => input),
      ),
      getUserBaseCurrency(getExpenseDb(), userId),
    ]);
    const createdExpenses = await prisma.$transaction(async (tx) => {
      const tagIdsByName = await resolveTagIdMap(
        tx,
        userId,
        validItems.flatMap(({ input }) => input.tags ?? []),
      );
      const created = [];
      for (const [index, { input: item }] of validItems.entries()) {
        created.push(
          await insertExpense(
            tx,
            userId,
            item,
            valuations[index],
            tagIdsByName,
          ),
        );
      }
      return created;
    });

    return {
      preview: false,
      created: createdExpenses.length,
      items: createdExpenses.map((expense) =>
        present(expense, displayCurrency),
      ),
      errors: [],
    };
  }

  errors.push(...categoryErrors);
  const insertable = validItems.filter(({ input }) =>
    ownedCategories.has(input.categoryId),
  );
  if (insertable.length === 0) {
    return {
      preview: false,
      created: 0,
      items: [],
      errors: errors.sort((a, b) => a.index - b.index),
    };
  }
  const [valuations, displayCurrency, tagIdsByName] = await Promise.all([
    resolveValuations(
      userId,
      insertable.map(({ input }) => input),
    ),
    getUserBaseCurrency(prisma, userId),
    resolveTagIdMap(
      prisma,
      userId,
      insertable.flatMap(({ input }) => input.tags ?? []),
    ),
  ]);

  const createdExpenses = [];
  for (const [position, { index, input: item }] of insertable.entries()) {
    try {
      const expense = await insertExpense(
        prisma,
        userId,
        item,
        valuations[position],
        tagIdsByName,
      );
      createdExpenses.push(present(expense, displayCurrency));
    } catch (error) {
      errors.push({
        index,
        message: error instanceof Error ? error.message : "Invalid expense",
      });
    }
  }

  return {
    preview: false,
    created: createdExpenses.length,
    items: createdExpenses,
    errors: errors.sort((a, b) => a.index - b.index),
  };
}
