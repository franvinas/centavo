import {
  parseDateOnly,
  positiveInteger,
  todayInTimezone,
} from "@/lib/date-only";
import { cache } from "react";
import { prisma } from "@/lib/db";
import { presentExpense, sumDisplayAmounts } from "@/lib/expense-valuation";
import {
  anyTagWhere,
  expenseTagsInclude,
  flattenExpenseTags,
} from "@/lib/services/tags";

const expenseInclude = { category: true, tags: expenseTagsInclude } as const;
const valuationSelect = {
  amount: true,
  currency: true,
  usdAmount: true,
  usdExchangeRate: true,
  conversionRates: true,
} as const;

interface GetExpensesOptions {
  userId: string;
  from?: string;
  to?: string;
  categoryId?: string;
  /** Normalized tag names; matches expenses carrying any of them. */
  tags?: string[];
  search?: string;
  page?: number;
  limit?: number;
}

export async function getExpenses({
  userId,
  from,
  to,
  categoryId,
  tags,
  search,
  page = 1,
  limit = 50,
}: GetExpensesOptions) {
  page = positiveInteger(page, 1, 1_000_000);
  limit = positiveInteger(limit, 50, 100);
  const fromDate = parseDateOnly(from);
  const toDate = parseDateOnly(to);
  const where: Record<string, unknown> = { userId };

  if (fromDate || toDate) {
    where.date = {
      ...(fromDate ? { gte: fromDate } : {}),
      ...(toDate ? { lte: toDate } : {}),
    };
  }
  if (categoryId) where.categoryId = categoryId;
  if (tags?.length) where.tags = anyTagWhere(tags, userId);
  if (search) where.description = { contains: search, mode: "insensitive" };

  // Filtered totals cover every matching row, not just this page. Rows in
  // the display currency are summed in SQL (exact decimals), so only the
  // foreign-currency rows, with their rate snapshots, are loaded to convert.
  const userPromise = (async () =>
    prisma.user.findUnique({
      where: { id: userId },
      select: { baseCurrency: true },
    }))();
  const [expenses, groups, user, foreign] = await Promise.all([
    prisma.expense.findMany({
      where,
      include: expenseInclude,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.expense.groupBy({
      by: ["currency"],
      where,
      _sum: { amount: true },
      _count: { _all: true },
    }),
    userPromise,
    userPromise.then((user) =>
      prisma.expense.findMany({
        where: { ...where, currency: { not: user?.baseCurrency ?? "USD" } },
        select: valuationSelect,
      }),
    ),
  ]);

  const baseCurrency = user?.baseCurrency ?? "USD";
  const total = (groups ?? []).reduce(
    (count, group) => count + group._count._all,
    0,
  );
  const baseSum = (groups ?? []).find(
    (group) => group.currency === baseCurrency,
  )?._sum.amount;
  const converted = sumDisplayAmounts(
    (foreign ?? []).filter((expense) => expense.currency !== baseCurrency),
    baseCurrency,
  );
  const cents =
    Math.round(Number(baseSum ?? 0) * 100) + Math.round(converted.total * 100);
  return {
    expenses: expenses.map((expense) =>
      presentExpense(flattenExpenseTags(expense), baseCurrency),
    ),
    total,
    totalAmount: cents / 100,
    pendingConversionCount: converted.pendingConversionCount,
    baseCurrency,
    page,
    totalPages: Math.ceil(total / limit),
  };
}

export async function getExpenseById(id: string, userId: string) {
  const expense = await prisma.expense.findFirst({
    where: { id, userId },
    include: expenseInclude,
  });
  return expense ? flattenExpenseTags(expense) : null;
}

/**
 * The dashboard's month-to-date summary. Pass the user's display currency
 * and timezone when the caller already has them (saves a lookup); the
 * function is request-memoized, so callers should pass the same arguments.
 */
export const getExpenseSummary = cache(async function getExpenseSummary(
  userId: string,
  baseCurrencyHint?: string,
  timezoneHint?: string | null,
) {
  const user =
    baseCurrencyHint === undefined || timezoneHint === undefined
      ? await prisma.user.findUnique({
          where: { id: userId },
          select: { baseCurrency: true, timezone: true },
        })
      : { baseCurrency: baseCurrencyHint, timezone: timezoneHint };
  const baseCurrency = user?.baseCurrency ?? "USD";
  const now = todayInTimezone(user?.timezone ?? "UTC");
  const startOfMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const startOfNextMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  const startOfLastMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
  );

  const [currentMonthExpenses, lastMonthExpenses] = await Promise.all([
    prisma.expense.findMany({
      where: { userId, date: { gte: startOfMonth, lt: startOfNextMonth } },
      include: expenseInclude,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
    // Only the total is shown for last month.
    prisma.expense.findMany({
      where: {
        userId,
        date: { gte: startOfLastMonth, lt: startOfMonth },
      },
      select: valuationSelect,
    }),
  ]);

  const current = sumDisplayAmounts(currentMonthExpenses, baseCurrency);
  const last = sumDisplayAmounts(lastMonthExpenses, baseCurrency);
  return {
    baseCurrency,
    totalSpent: current.total,
    pendingConversionCount: current.pendingConversionCount,
    expenseCount: currentMonthExpenses.length,
    lastMonthTotal: last.total,
    lastMonthPendingConversionCount: last.pendingConversionCount,
    lastMonthCount: lastMonthExpenses.length,
    recentExpenses: currentMonthExpenses.map((expense) =>
      presentExpense(flattenExpenseTags(expense), baseCurrency),
    ),
  };
});
