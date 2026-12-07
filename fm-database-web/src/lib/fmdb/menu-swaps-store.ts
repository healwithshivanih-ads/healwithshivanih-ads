import "server-only";

/**
 * Menu swaps — the disk half. See menu-swaps.ts for the shape and the why.
 * Writes go to `_menu_swaps.<this host>.jsonl` only; reads merge every host's
 * file. app-staging-action.py copies Fly's file back to the Mac.
 */
import fs from "node:fs";
import path from "node:path";
import { clientDir, currentHost } from "./client-thread";
import { foldMenuSwaps, parseMenuSwapLines, type MenuSwapLine } from "./menu-swaps";

export function menuSwapFileName(host: string): string {
  return `_menu_swaps.${host.replace(/[^a-z0-9]/gi, "").toLowerCase() || "unknown"}.jsonl`;
}

export function appendMenuSwap(clientId: string, line: MenuSwapLine): boolean {
  const dir = clientDir(clientId);
  if (!dir) return false;
  fs.appendFileSync(path.join(dir, menuSwapFileName(currentHost())), JSON.stringify(line) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return true;
}

export function loadMenuSwaps(clientId: string, plan: string): Map<string, string> {
  const dir = clientDir(clientId);
  if (!dir) return new Map();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return new Map();
  }
  const lines: MenuSwapLine[] = [];
  for (const n of names) {
    if (!/^_menu_swaps\.[a-z0-9]+\.jsonl$/.test(n)) continue;
    try {
      lines.push(...parseMenuSwapLines(fs.readFileSync(path.join(dir, n), "utf8")));
    } catch {
      /* the other host's copy still reads */
    }
  }
  return foldMenuSwaps(lines, plan);
}
