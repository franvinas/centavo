import { describe, it, expect, beforeEach } from "vitest";
import { prismaMock, resetPrismaMock } from "@/test-utils/prisma-mock";
import { createPrismaExpense } from "@/test-utils/factories";
import { getExpenses, getExpenseById, getExpenseSummary } from "../expenses";

// groupBy's overloads defeat the deep mock's typing.
const mockGroupBy = (value: unknown) =>
  (
    prismaMock.expense.groupBy as unknown as {
      mockResolvedValue: (value: unknown) => void;
    }
  ).mockResolvedValue(value);

beforeEach(() => {
  resetPrismaMock();
});

describe("getExpenses", () => {
  it("returns paginated expenses for a user", async () => {
    const expenses = [
      createPrismaExpense(),
      createPrismaExpense({ description: "Dinner" }),
    ];
    prismaMock.expense.findMany.mockResolvedValue(expenses as never);
    mockGroupBy([
      { currency: "USD", _sum: { amount: 0 }, _count: { _all: 2 } },
    ] as never);

    const result = await getExpenses({ userId: "user-1" });

    expect(result.expenses).toHaveLength(2);
    expect(result.total).toBe(2);
    expect(result.page).toBe(1);
    expect(result.totalPages).toBe(1);
    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1" },
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        skip: 0,
        take: 50,
      }),
    );
  });

  it("applies date filters", async () => {
    prismaMock.expense.findMany.mockResolvedValue([] as never);
    mockGroupBy([
      { currency: "USD", _sum: { amount: 0 }, _count: { _all: 0 } },
    ] as never);

    await getExpenses({
      userId: "user-1",
      from: "2025-01-01",
      to: "2025-01-31",
    });

    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          date: {
            gte: new Date("2025-01-01"),
            lte: new Date("2025-01-31"),
          },
        }),
      }),
    );
  });

  it("applies category filter", async () => {
    prismaMock.expense.findMany.mockResolvedValue([] as never);
    mockGroupBy([
      { currency: "USD", _sum: { amount: 0 }, _count: { _all: 0 } },
    ] as never);

    await getExpenses({ userId: "user-1", categoryId: "cat-1" });

    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ categoryId: "cat-1" }),
      }),
    );
  });

  it("applies search filter", async () => {
    prismaMock.expense.findMany.mockResolvedValue([] as never);
    mockGroupBy([
      { currency: "USD", _sum: { amount: 0 }, _count: { _all: 0 } },
    ] as never);

    await getExpenses({ userId: "user-1", search: "lunch" });

    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          description: { contains: "lunch", mode: "insensitive" },
        }),
      }),
    );
  });

  it("handles pagination", async () => {
    prismaMock.expense.findMany.mockResolvedValue([] as never);
    mockGroupBy([
      { currency: "USD", _sum: { amount: 0 }, _count: { _all: 100 } },
    ] as never);

    const result = await getExpenses({ userId: "user-1", page: 2, limit: 10 });

    expect(result.totalPages).toBe(10);
    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 }),
    );
  });
});

describe("getExpenseById", () => {
  it("returns expense for matching id and userId", async () => {
    const expense = createPrismaExpense({
      tags: [
        {
          expenseId: "exp-1",
          tagId: "tag-1",
          tag: { id: "tag-1", name: "trip" },
        },
      ],
    });
    prismaMock.expense.findFirst.mockResolvedValue(expense as never);

    const result = await getExpenseById("exp-1", "user-1");

    expect(result).toEqual({
      ...expense,
      tags: [{ id: "tag-1", name: "trip" }],
    });
    expect(prismaMock.expense.findFirst).toHaveBeenCalledWith({
      where: { id: "exp-1", userId: "user-1" },
      include: {
        category: true,
        tags: expect.objectContaining({ orderBy: { tag: { name: "asc" } } }),
      },
    });
  });

  it("returns null when not found", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(null as never);

    const result = await getExpenseById("nonexistent", "user-1");
    expect(result).toBeNull();
  });
});

describe("getExpenses totals", () => {
  const rates = {
    USD: { rate: 1, date: "2025-01-15", source: "identity" },
    ARS: {
      rate: 1000,
      date: "2025-01-15",
      source: "argentinadatos:blue:venta",
    },
  };

  it("sums display-currency rows in SQL and converts only the others", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      baseCurrency: "ARS",
    } as never);
    mockGroupBy([
      { currency: "ARS", _sum: { amount: 1234.56 }, _count: { _all: 3 } },
      { currency: "USD", _sum: { amount: 12 }, _count: { _all: 2 } },
    ] as never);
    prismaMock.expense.findMany
      // page
      .mockResolvedValueOnce([] as never)
      // foreign-currency rows with their rate snapshots
      .mockResolvedValueOnce([
        createPrismaExpense({
          amount: 10,
          currency: "USD",
          usdAmount: 10,
          conversionRates: rates,
        }),
        createPrismaExpense({
          amount: 2,
          currency: "USD",
          usdAmount: null,
          conversionRates: null,
        }),
      ] as never);

    const result = await getExpenses({ userId: "user-1" });

    expect(result.total).toBe(5);
    expect(result.totalAmount).toBe(1234.56 + 10000);
    expect(result.pendingConversionCount).toBe(1);
    expect(prismaMock.expense.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", currency: { not: "ARS" } },
      }),
    );
  });
});

describe("getExpenseSummary", () => {
  it("returns summary with totals", async () => {
    const currentExpenses = [
      createPrismaExpense({ amount: 100, baseAmount: 999 }),
      createPrismaExpense({ amount: 50, baseAmount: 999 }),
    ];
    const lastMonthExpenses = [
      createPrismaExpense({ amount: 200, baseAmount: 999 }),
    ];

    prismaMock.expense.findMany
      .mockResolvedValueOnce(currentExpenses as never)
      .mockResolvedValueOnce(lastMonthExpenses as never);

    const result = await getExpenseSummary("user-1");

    expect(result.totalSpent).toBe(150);
    expect(result.expenseCount).toBe(2);
    expect(result.lastMonthTotal).toBe(200);
    expect(result.lastMonthCount).toBe(1);
    expect(result.recentExpenses).toHaveLength(2);
  });
});
