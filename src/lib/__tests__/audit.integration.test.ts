// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { consumeRateLimit } from "@/lib/rate-limit";
import { completeSetupForUser } from "@/lib/services/setup";
import { randomUUID } from "node:crypto";

const url = process.env.AUDIT_TEST_DATABASE_URL;
const userId = `audit-${randomUUID()}`;
describe.skipIf(!url)("database audit regressions", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname))
      throw new Error("Integration tests require a disposable local database");
    process.env.DATABASE_URL = url;
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test`, name: "Before" },
    });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });
  it("enforces a shared atomic rate limit under concurrent requests", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => consumeRateLimit(userId, 5, 60)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.every((r) => r.retryAfter > 0 && r.retryAfter <= 60)).toBe(
      true,
    );
  });
  it("rolls back onboarding if category seeding fails", async () => {
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION audit_seed_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id = '${userId}' THEN RAISE EXCEPTION 'forced seed failure'; END IF; RETURN NEW; END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER audit_seed_failure BEFORE INSERT ON categories FOR EACH ROW EXECUTE FUNCTION audit_seed_failure()`,
    );
    try {
      await expect(
        completeSetupForUser(userId, {
          name: "Must roll back",
          locale: "es",
          baseCurrency: "ARS",
        }),
      ).rejects.toThrow();
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).name,
      ).toBe("Before");
      expect(await prisma.category.count({ where: { userId } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER audit_seed_failure ON categories`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION audit_seed_failure()`);
    }
  });
  it("serializes onboarding and seeds categories only once", async () => {
    await Promise.all(
      Array.from({ length: 4 }, () =>
        completeSetupForUser(userId, {
          name: "After",
          locale: "es",
          baseCurrency: "ARS",
        }),
      ),
    );
    expect(await prisma.category.count({ where: { userId } })).toBe(8);
  });
});
