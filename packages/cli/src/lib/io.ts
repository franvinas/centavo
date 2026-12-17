import os from "node:os";
import { loadBuiltin } from "./builtin";

// readline and child_process are only needed for prompts and opening a
// browser, so they load on first use instead of at CLI startup.
function createInterface() {
  const readline = loadBuiltin<typeof import("node:readline/promises")>(
    "node:readline/promises",
  );
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
}

export async function confirm(message: string) {
  const rl = createInterface();
  try {
    const answer = await rl.question(`${message} [y/N] `);
    return answer.trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

export async function prompt(message: string) {
  const rl = createInterface();
  try {
    return (await rl.question(message)).trim();
  } finally {
    rl.close();
  }
}

export async function openBrowser(url: string) {
  const platform = os.platform();
  const command =
    platform === "darwin"
      ? ["open", url]
      : platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];

  const { spawn } =
    loadBuiltin<typeof import("node:child_process")>("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), {
      stdio: "ignore",
      detached: true,
    });

    child.on("error", reject);
    child.unref();
    resolve();
  });
}
