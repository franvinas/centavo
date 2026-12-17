// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { expenseCommand } from "./expenses";
import { tagCommand } from "./tags";
import { createApiClient } from "../lib/api";
import { maybeConfirm } from "../lib/helpers";
import type { CommandSpec, ParsedCommandInput } from "../lib/types";

vi.mock("../lib/api", () => ({
  createApiClient: vi.fn(),
}));

vi.mock("../lib/helpers", async (original) => ({
  ...(await original<typeof import("../lib/helpers")>()),
  maybeConfirm: vi.fn(),
}));

const TAGS = [
  {
    id: "tag-1",
    name: "japan-trip",
    expenseCount: 2,
    total: 120,
    currency: "USD",
    pendingConversionCount: 0,
  },
  {
    id: "tag-2",
    name: "work",
    expenseCount: 1,
    total: 9,
    currency: "USD",
    pendingConversionCount: 1,
  },
];

const EXPENSE = {
  id: "exp-1",
  amount: "12.50",
  currency: "USD",
  baseAmount: "12.50",
  description: "Coffee",
  date: "2026-12-01T00:00:00.000Z",
  notes: "keep me",
  category: { id: "cat-1", name: "Food" },
  tags: [{ id: "tag-2", name: "work" }],
};

const request = vi.fn();
const stdoutWrite = vi
  .spyOn(process.stdout, "write")
  .mockImplementation(() => true);

function routeRequests(overrides: Record<string, unknown> = {}) {
  request.mockImplementation(
    async (path: string, init?: { method?: string }) => {
      const key = `${init?.method ?? "GET"} ${path.split("?")[0]}`;
      if (key in overrides) return overrides[key];
      if (key === "GET /api/tags") return { tags: TAGS };
      if (key === "GET /api/user") return { user: { baseCurrency: "USD" } };
      if (key === "GET /api/categories")
        return { categories: [{ id: "cat-1", name: "Food" }] };
      if (key === "GET /api/expenses/exp-1") return { expense: EXPENSE };
      throw new Error(`Unexpected request: ${key}`);
    },
  );
}

function sub(parent: CommandSpec, name: string) {
  return parent.subcommands!.find((entry) => entry.name === name)!;
}

function run(command: CommandSpec, input: Partial<ParsedCommandInput>) {
  return command.run!(
    { stdout: process.stdout, stderr: process.stderr },
    { options: {}, positionals: [], ...input },
  );
}

function callsTo(method: string, path: string) {
  return request.mock.calls.filter(
    ([p, init]) =>
      String(p).split("?")[0] === path && (init?.method ?? "GET") === method,
  );
}

function output() {
  return stdoutWrite.mock.calls.map((call) => String(call[0])).join("");
}

beforeEach(() => {
  request.mockReset();
  stdoutWrite.mockClear();
  vi.mocked(maybeConfirm).mockReset().mockResolvedValue(true);
  vi.mocked(createApiClient).mockResolvedValue({
    baseUrl: "http://localhost:3000",
    token: "token",
    persistBaseUrl: vi.fn(),
    request,
  });
});

describe("expense add tags", () => {
  it("accepts tag IDs and names, repeatable and comma-separated", async () => {
    routeRequests({
      "POST /api/expenses": { expense: { ...EXPENSE, tags: [] } },
    });
    await run(sub(expenseCommand, "add"), {
      options: {
        amount: 12.5,
        description: "Coffee",
        category: "Food",
        tag: ["tag-1", "#Reimbursable"],
        tags: "work, new one",
      },
    });
    const [[, init]] = callsTo("POST", "/api/expenses");
    expect(init.json.tags).toEqual([
      "japan-trip",
      "reimbursable",
      "work",
      "new one",
    ]);
  });

  it("does not fetch tags when none are given", async () => {
    routeRequests({ "POST /api/expenses": { expense: EXPENSE } });
    await run(sub(expenseCommand, "add"), {
      options: { amount: 1, description: "x", category: "Food" },
    });
    expect(callsTo("GET", "/api/tags")).toHaveLength(0);
    expect(callsTo("POST", "/api/expenses")[0][1].json.tags).toEqual([]);
  });
});

describe("expense edit tags", () => {
  it("adds a tag to one expense without touching other fields", async () => {
    routeRequests({
      "POST /api/expenses/bulk-update": {
        preview: false,
        matched: 1,
        changed: 1,
        items: [{ ...EXPENSE, tags: [...EXPENSE.tags, TAGS[0]] }],
      },
    });
    await run(sub(expenseCommand, "edit"), {
      options: { "add-tag": ["tag-1"] },
      positionals: ["exp-1"],
    });
    expect(maybeConfirm).not.toHaveBeenCalled();
    const calls = callsTo("POST", "/api/expenses/bulk-update");
    expect(calls).toHaveLength(1);
    expect(calls[0][1].json).toEqual({
      selectors: { ids: ["exp-1"] },
      data: { addTags: ["japan-trip"] },
      preview: false,
    });
    expect(output()).toContain("Tags: work, japan-trip");
  });

  it("adds and removes tags in batch mode selected by tag", async () => {
    routeRequests({
      "POST /api/expenses/bulk-update": { preview: false, changed: 2 },
    });
    await run(sub(expenseCommand, "edit"), {
      options: {
        tag: ["tag-2"],
        "add-tag": ["japan-trip"],
        "remove-tag": ["work"],
        yes: true,
      },
    });
    expect(callsTo("GET", "/api/tags")).toHaveLength(1);
    expect(callsTo("POST", "/api/expenses/bulk-update")[0][1].json).toEqual({
      selectors: { tags: ["work"] },
      data: { addTags: ["japan-trip"], removeTags: ["work"] },
      preview: false,
    });
  });

  it("replaces all tags of one expense with --tags", async () => {
    routeRequests({ "PUT /api/expenses/exp-1": { expense: EXPENSE } });
    await run(sub(expenseCommand, "edit"), {
      options: { tags: "tag-1,reimbursable", "remove-tag": ["reimbursable"] },
      positionals: ["exp-1"],
    });
    expect(callsTo("PUT", "/api/expenses/exp-1")[0][1].json).toEqual({
      tags: ["japan-trip"],
    });
  });

  it("supports --set tags= and --clear-tags on a single expense", async () => {
    routeRequests({ "PUT /api/expenses/exp-1": { expense: EXPENSE } });
    await run(sub(expenseCommand, "edit"), {
      options: { set: ["tags=a;b", "notes=x=y"] },
      positionals: ["exp-1"],
    });
    await run(sub(expenseCommand, "edit"), {
      options: { "clear-tags": true, "clear-notes": true },
      positionals: ["exp-1"],
    });
    const puts = callsTo("PUT", "/api/expenses/exp-1");
    expect(puts[0][1].json).toEqual({ notes: "x=y", tags: ["a", "b"] });
    expect(puts[1][1].json).toEqual({ notes: "", tags: [] });
  });

  it("previews a tag replacement without writing", async () => {
    routeRequests();
    await run(sub(expenseCommand, "edit"), {
      options: { tags: "japan-trip", preview: true },
      positionals: ["exp-1"],
    });
    expect(callsTo("PUT", "/api/expenses/exp-1")).toHaveLength(0);
    expect(output()).toContain("Tags: work -> japan-trip");
  });

  it("rejects --tag with an expense ID and --tags in batch mode", async () => {
    routeRequests();
    await expect(
      run(sub(expenseCommand, "edit"), {
        options: { tag: ["work"] },
        positionals: ["exp-1"],
      }),
    ).rejects.toThrow("--add-tag");
    await expect(
      run(sub(expenseCommand, "edit"), {
        options: { search: "Coffee", tags: "work" },
      }),
    ).rejects.toThrow("In batch mode use --add-tag");
    expect(request).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: "PUT" }),
    );
  });
});

describe("expense list/show tags", () => {
  it("filters by tag ID or name and keeps tags in JSON", async () => {
    const list = { expenses: [EXPENSE], total: 1, page: 1, totalPages: 1 };
    routeRequests({ "GET /api/expenses": list });
    await run(sub(expenseCommand, "list"), {
      options: { tag: ["tag-1", "Work"], json: true },
    });
    const [[path]] = callsTo("GET", "/api/expenses");
    expect(new URL(path, "http://x").searchParams.get("tags")).toBe(
      "japan-trip,work",
    );
    expect(JSON.parse(output()).expenses[0].tags).toEqual(EXPENSE.tags);
  });

  it("shows tags in the table and detail view", async () => {
    routeRequests({
      "GET /api/expenses": {
        expenses: [EXPENSE],
        total: 1,
        page: 1,
        totalPages: 1,
      },
    });
    await run(sub(expenseCommand, "list"), {});
    expect(output()).toMatch(/Tags/);
    expect(output()).toMatch(/Coffee\s+Food\s+work/);

    stdoutWrite.mockClear();
    await run(sub(expenseCommand, "show"), { positionals: ["exp-1"] });
    expect(output()).toMatch(/tags\s+work/);
  });
});

describe("tag command", () => {
  it("lists tags with counts and totals", async () => {
    routeRequests();
    await run(sub(tagCommand, "list"), {});
    expect(output()).toMatch(/tag-1\s+japan-trip\s+2\s+\$120\.00/);
    expect(output()).toContain("(+1 pending)");
  });

  it("renames a tag found by name", async () => {
    routeRequests({
      "PUT /api/tags/tag-1": {
        tag: { id: "tag-1", name: "japan" },
        merged: false,
      },
    });
    await run(sub(tagCommand, "edit"), {
      options: { name: "japan" },
      positionals: ["Japan-Trip"],
    });
    expect(callsTo("PUT", "/api/tags/tag-1")[0][1].json).toEqual({
      name: "japan",
    });
    expect(output()).toContain("Renamed tag japan-trip to japan.");
  });

  it("merges a tag into another", async () => {
    routeRequests({
      "PUT /api/tags/tag-2": { tag: TAGS[0], merged: true },
    });
    await run(sub(tagCommand, "merge"), {
      options: { into: "tag-1", yes: true },
      positionals: ["work"],
    });
    expect(callsTo("PUT", "/api/tags/tag-2")[0][1].json).toEqual({
      name: "japan-trip",
    });
  });

  it("deletes a tag after confirmation and fails on unknown tags", async () => {
    routeRequests({ "DELETE /api/tags/tag-2": { success: true } });
    await run(sub(tagCommand, "delete"), { positionals: ["#work"] });
    expect(maybeConfirm).toHaveBeenCalled();
    expect(callsTo("DELETE", "/api/tags/tag-2")).toHaveLength(1);

    await expect(
      run(sub(tagCommand, "delete"), { positionals: ["nope"] }),
    ).rejects.toThrow("Tag not found: nope");
  });
});
