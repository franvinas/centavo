import { cache } from "react";
import { prisma } from "@/lib/db";
import { getDisplayAmount, sumDisplayAmounts } from "@/lib/expense-valuation";
import type {
  AnalyticsSummary,
  CategorySpending,
  TimeSeriesPoint,
  CurrencySpending,
  TagSpending,
} from "@/types/analytics";

interface AnalyticsParams {
  userId: string;
  from: Date;
  to: Date;
  baseCurrency?: string;
}

const valuationSelect = {
  amount: true,
  currency: true,
  usdAmount: true,
  usdExchangeRate: true,
  conversionRates: true,
} as const;

/**
 * Every expense in the period with just the columns the aggregations read.
 * Rows already in the display currency need no rate snapshot, so they are
 * loaded without it. Memoized per request: the analytics page's summary,
 * category and currency breakdowns share one load of the same period.
 */
const loadPeriodExpenses = cache(async function loadPeriodExpenses(
  userId: string,
  fromIso: string,
  toIso: string,
  currency: string,
) {
  const where = {
    userId,
    date: { gte: new Date(fromIso), lte: new Date(toIso) },
  };
  const select = {
    amount: true,
    currency: true,
    date: true,
    categoryId: true,
    category: { select: { name: true, color: true, icon: true } },
  } as const;
  const [inDisplayCurrency, converted] = await Promise.all([
    prisma.expense.findMany({ where: { ...where, currency }, select }),
    prisma.expense.findMany({
      where: { ...where, currency: { not: currency } },
      select: { ...select, ...valuationSelect },
    }),
  ]);
  return [
    ...inDisplayCurrency.filter((expense) => expense.currency === currency),
    ...converted.filter((expense) => expense.currency !== currency),
  ];
});

async function resolveBaseCurrency(userId: string, baseCurrency?: string) {
  if (baseCurrency) return baseCurrency;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  return user?.baseCurrency ?? "USD";
}

async function getValuedExpenses({
  userId,
  from,
  to,
  baseCurrency,
}: AnalyticsParams) {
  const currency = await resolveBaseCurrency(userId, baseCurrency);
  const expenses = await loadPeriodExpenses(
    userId,
    from.toISOString(),
    to.toISOString(),
    currency,
  );
  return { expenses, currency };
}

export async function getAnalyticsSummary(
  params: AnalyticsParams,
): Promise<AnalyticsSummary> {
  const { expenses, currency } = await getValuedExpenses(params);
  const { total, pendingConversionCount } = sumDisplayAmounts(
    expenses,
    currency,
  );
  const days = Math.max(
    1,
    Math.round((params.to.getTime() - params.from.getTime()) / 86400000) + 1,
  );
  return {
    totalSpent: total,
    transactionCount: expenses.length,
    dailyAverage: total / days,
    pendingConversionCount,
  };
}

export async function getSpendingByCategory(
  params: AnalyticsParams,
): Promise<CategorySpending[]> {
  const { expenses, currency } = await getValuedExpenses(params);
  const groups = new Map<string, CategorySpending>();
  for (const expense of expenses) {
    const group = groups.get(expense.categoryId) ?? {
      categoryId: expense.categoryId,
      name: expense.category.name,
      color: expense.category.color,
      icon: expense.category.icon ?? "MoreHorizontal",
      total: 0,
      count: 0,
      pendingConversionCount: 0,
    };
    const value = getDisplayAmount(expense, currency);
    group.count++;
    if (value === null)
      group.pendingConversionCount = (group.pendingConversionCount ?? 0) + 1;
    else group.total = Math.round((group.total + value) * 100) / 100;
    groups.set(expense.categoryId, group);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

export async function getSpendingOverTime(
  params: AnalyticsParams,
): Promise<TimeSeriesPoint[]> {
  const { expenses, currency } = await getValuedExpenses(params);
  const groups = new Map<string, TimeSeriesPoint>();
  for (const expense of expenses) {
    const period = expense.date.toISOString().slice(0, 7);
    const group = groups.get(period) ?? {
      period,
      total: 0,
      pendingConversionCount: 0,
    };
    const value = getDisplayAmount(expense, currency);
    if (value === null)
      group.pendingConversionCount = (group.pendingConversionCount ?? 0) + 1;
    else group.total = Math.round((group.total + value) * 100) / 100;
    groups.set(period, group);
  }
  const result: TimeSeriesPoint[] = [];
  const cursor = new Date(
    Date.UTC(params.from.getUTCFullYear(), params.from.getUTCMonth(), 1),
  );
  const end = new Date(
    Date.UTC(params.to.getUTCFullYear(), params.to.getUTCMonth(), 1),
  );
  while (cursor <= end) {
    const period = cursor.toISOString().slice(0, 7);
    result.push(
      groups.get(period) ?? { period, total: 0, pendingConversionCount: 0 },
    );
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return result;
}

export async function getSpendingByCurrency(
  params: AnalyticsParams,
): Promise<CurrencySpending[]> {
  const { expenses, currency } = await getValuedExpenses(params);
  const groups = new Map<string, CurrencySpending>();
  for (const expense of expenses) {
    const group = groups.get(expense.currency) ?? {
      currency: expense.currency,
      originalTotal: 0,
      baseTotal: 0,
      count: 0,
      pendingConversionCount: 0,
    };
    group.originalTotal =
      Math.round((group.originalTotal + Number(expense.amount)) * 100) / 100;
    group.count++;
    const value = getDisplayAmount(expense, currency);
    if (value === null)
      group.pendingConversionCount = (group.pendingConversionCount ?? 0) + 1;
    else group.baseTotal = Math.round((group.baseTotal + value) * 100) / 100;
    groups.set(expense.currency, group);
  }
  return [...groups.values()].sort((a, b) => b.baseTotal - a.baseTotal);
}

/**
 * Spending per tag in the period. An expense with several tags counts toward
 * each of them, so these totals don't add up to the period total.
 */
export async function getSpendingByTag({
  userId,
  from,
  to,
  baseCurrency,
}: AnalyticsParams): Promise<TagSpending[]> {
  const [currency, expenses] = await Promise.all([
    resolveBaseCurrency(userId, baseCurrency),
    prisma.expense.findMany({
      where: { userId, date: { gte: from, lte: to }, tags: { some: {} } },
      select: {
        ...valuationSelect,
        tags: { select: { tag: { select: { id: true, name: true } } } },
      },
    }),
  ]);
  const groups = new Map<string, TagSpending>();
  for (const expense of expenses) {
    const value = getDisplayAmount(expense, currency);
    for (const { tag } of expense.tags) {
      const group = groups.get(tag.id) ?? {
        tagId: tag.id,
        name: tag.name,
        total: 0,
        count: 0,
        pendingConversionCount: 0,
      };
      group.count++;
      if (value === null)
        group.pendingConversionCount = (group.pendingConversionCount ?? 0) + 1;
      else group.total = Math.round((group.total + value) * 100) / 100;
      groups.set(tag.id, group);
    }
  }
  return [...groups.values()].sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  );
}
