import { createApiClient } from "../lib/api";
import {
  formatMoney,
  getBooleanOption,
  getStringOption,
  listTags,
  maybeConfirm,
  requirePositional,
  resolveTag,
  type TagRecord,
} from "../lib/helpers";
import { printJson, printTable } from "../lib/output";
import type { CommandSpec } from "../lib/types";

const jsonOption = {
  name: "json",
  description: "Print machine-readable JSON output.",
  type: "boolean",
} as const;

function formatTotal(tag: TagRecord) {
  if (tag.total === undefined || !tag.currency) return "";
  const pending = tag.pendingConversionCount ?? 0;
  return `${formatMoney(tag.total, tag.currency)}${
    pending ? ` (+${pending} pending)` : ""
  }`;
}

export function printTagTable(tags: TagRecord[]) {
  printTable(
    ["ID", "Name", "Expenses", "Total"],
    tags.map((tag) => [
      tag.id,
      tag.name,
      String(tag.expenseCount ?? ""),
      formatTotal(tag),
    ]),
  );
}

async function renameTag(
  baseUrl: string | undefined,
  tag: TagRecord,
  name: string,
) {
  const api = await createApiClient({ baseUrl });
  return api.request<{ tag: TagRecord; merged: boolean }>(
    `/api/tags/${encodeURIComponent(tag.id)}`,
    { method: "PUT", json: { name } },
  );
}

const listCommand: CommandSpec = {
  name: "list",
  summary: "List tags with expense counts and totals.",
  usage: ["centavo tag list [--json]"],
  options: [jsonOption],
  notes: [
    "Totals are in your base currency. An expense with several tags counts toward each, so totals do not add up.",
  ],
  run: async (context, input) => {
    const tags = await listTags(context.baseUrl);

    if (getBooleanOption(input.options, "json")) {
      printJson(tags);
      return 0;
    }

    if (tags.length === 0) {
      process.stdout.write(
        "No tags yet. Tag an expense with `centavo expense edit <id> --add-tag <tag>`.\n",
      );
      return 0;
    }

    printTagTable(tags);
    return 0;
  },
};

const editCommand: CommandSpec = {
  name: "edit",
  summary: "Rename a tag (renaming onto an existing tag merges them).",
  usage: ["centavo tag edit <tag> --name <new-name> [--json]"],
  options: [
    {
      name: "name",
      description: "New tag name.",
      type: "string",
      placeholder: "name",
    },
    jsonOption,
  ],
  examples: ["centavo tag edit japan --name japan-trip"],
  notes: ["<tag> is a tag ID or exact name."],
  run: async (context, input) => {
    const value = requirePositional(input.positionals, 0, "<tag>");
    const name = getStringOption(input.options, "name");
    if (!name) throw new Error("--name is required.");

    const tag = await resolveTag(value, context.baseUrl);
    const response = await renameTag(context.baseUrl, tag, name);

    if (getBooleanOption(input.options, "json")) {
      printJson(response);
      return 0;
    }

    process.stdout.write(
      response.merged
        ? `Merged tag ${tag.name} into ${response.tag.name}.\n`
        : `Renamed tag ${tag.name} to ${response.tag.name}.\n`,
    );
    return 0;
  },
};

const mergeCommand: CommandSpec = {
  name: "merge",
  summary: "Merge one tag into another; its expenses get the target tag.",
  usage: ["centavo tag merge <tag> --into <tag> [--yes] [--json]"],
  options: [
    {
      name: "into",
      description: "Target tag ID or exact name (must exist).",
      type: "string",
      placeholder: "tag",
    },
    {
      name: "yes",
      description: "Skip the confirmation prompt.",
      type: "boolean",
    },
    jsonOption,
  ],
  examples: ["centavo tag merge japon --into japan-trip --yes"],
  run: async (context, input) => {
    const value = requirePositional(input.positionals, 0, "<tag>");
    const intoValue = getStringOption(input.options, "into");
    if (!intoValue) throw new Error("--into is required.");

    const source = await resolveTag(value, context.baseUrl);
    const target = await resolveTag(intoValue, context.baseUrl);
    if (source.id === target.id) {
      throw new Error("Cannot merge a tag into itself.");
    }

    const confirmed = await maybeConfirm(
      `Merge tag ${source.name} into ${target.name}? ${source.name} will be deleted.`,
      getBooleanOption(input.options, "yes"),
    );
    if (!confirmed) return 0;

    const response = await renameTag(context.baseUrl, source, target.name);

    if (getBooleanOption(input.options, "json")) {
      printJson(response);
      return 0;
    }

    process.stdout.write(`Merged tag ${source.name} into ${target.name}.\n`);
    return 0;
  },
};

const deleteCommand: CommandSpec = {
  name: "delete",
  summary: "Delete a tag. Its expenses are kept, just untagged.",
  usage: ["centavo tag delete <tag> [--yes] [--json]"],
  options: [
    {
      name: "yes",
      description: "Skip the confirmation prompt.",
      type: "boolean",
    },
    jsonOption,
  ],
  examples: ["centavo tag delete old-trip --yes"],
  notes: ["<tag> is a tag ID or exact name."],
  run: async (context, input) => {
    const value = requirePositional(input.positionals, 0, "<tag>");
    const tag = await resolveTag(value, context.baseUrl);

    const confirmed = await maybeConfirm(
      `Delete tag ${tag.name}? It is removed from ${tag.expenseCount ?? 0} expense(s); the expenses are kept.`,
      getBooleanOption(input.options, "yes"),
    );
    if (!confirmed) return 0;

    const api = await createApiClient({ baseUrl: context.baseUrl });
    const response = await api.request<{ success: boolean }>(
      `/api/tags/${encodeURIComponent(tag.id)}`,
      { method: "DELETE" },
    );

    if (getBooleanOption(input.options, "json")) {
      printJson({ ...response, tag: { id: tag.id, name: tag.name } });
      return 0;
    }

    process.stdout.write(`Deleted tag ${tag.name}.\n`);
    return 0;
  },
};

export const tagCommand: CommandSpec = {
  name: "tag",
  summary: "Manage tags.",
  usage: [
    "centavo tag list",
    "centavo tag edit <tag> --name <new-name>",
    "centavo tag merge <tag> --into <tag>",
    "centavo tag delete <tag>",
  ],
  notes: [
    "Tags are created when first used on an expense:",
    "  centavo expense add ... --tag <tag>",
    "  centavo expense edit <expense-id> --add-tag <tag>",
    "Filter expenses with `centavo expense list --tag <tag>`.",
  ],
  subcommands: [listCommand, editCommand, mergeCommand, deleteCommand],
};
