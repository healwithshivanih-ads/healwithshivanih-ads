import "server-only";

/**
 * Blood-pressure readings — the disk half. See bp-tracking.ts for the shape.
 * Writes go to `_bp.<this host>.jsonl` only; reads merge every host's file.
 * app-staging-action.py copies Fly's lines back to the Mac.
 */
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { randomBytes } from "node:crypto";
import { clientDir, currentHost } from "./client-thread";
import { bpPlausible, bpSlotForHour, foldBp, parseBpLines, type BpReading, type BpSlot } from "./bp-tracking";

export function loadBp(clientId: string): BpReading[] {
  const dir = clientDir(clientId);
  if (!dir) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const lines: BpReading[] = [];
  for (const n of names) {
    if (!/^_bp\.[a-z0-9]+\.jsonl$/.test(n)) continue;
    try {
      lines.push(...parseBpLines(fs.readFileSync(path.join(dir, n), "utf8")));
    } catch {
      /* the other host's copy still reads */
    }
  }
  return foldBp(lines);
}

/** The client's own date and clock (client.yaml#timezone, else India). */
export function clientNow(clientId: string): { date: string; time: string } {
  let tz = "Asia/Kolkata";
  const dir = clientDir(clientId);
  try {
    const doc = dir ? (yaml.load(fs.readFileSync(path.join(dir, "client.yaml"), "utf8")) as Record<string, unknown>) : null;
    if (typeof doc?.timezone === "string" && doc.timezone.trim()) tz = doc.timezone.trim();
  } catch {
    /* keep the default */
  }
  const at = (zone: string) => {
    const now = new Date();
    return {
      date: now.toLocaleDateString("en-CA", { timeZone: zone }),
      time: now.toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" }),
    };
  };
  try {
    return at(tz);
  } catch {
    return at("Asia/Kolkata");
  }
}

/** Save one reading. `id` of one of today's readings corrects that one. */
export function saveBp(
  clientId: string,
  input: { sys: number; dia: number; slot?: BpSlot; id?: string },
): BpReading | null {
  const dir = clientDir(clientId);
  const sys = Math.round(input.sys);
  const dia = Math.round(input.dia);
  if (!dir || !bpPlausible(sys, dia)) return null;
  const now = clientNow(clientId);
  const old = input.id ? loadBp(clientId).find((r) => r.id === input.id && r.date === now.date) : undefined;
  const slot = old?.slot ?? input.slot ?? bpSlotForHour(parseInt(now.time, 10));
  const r: BpReading = {
    id: old?.id ?? `bp-${now.date}-${slot}-${randomBytes(4).toString("hex")}`,
    date: now.date,
    time: old?.time ?? now.time,
    slot,
    sys,
    dia,
    ts: new Date().toISOString(),
  };
  fs.appendFileSync(path.join(dir, `_bp.${currentHost()}.jsonl`), JSON.stringify(r) + "\n", { encoding: "utf8", mode: 0o600 });
  return r;
}
