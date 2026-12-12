"use server";

/**
 * Coach side of blood-pressure tracking (src/lib/fmdb/bp-tracking.ts): start,
 * add days, stop, load. Starting it sends nothing: it puts a card on the
 * client's Today and turns on two reminders for the days chosen.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import yaml from "js-yaml";
import { revalidatePath } from "next/cache";
import { dumpYaml } from "@/lib/fmdb/yaml-dump";
import { clientDir } from "@/lib/fmdb/client-thread";
import { clientNow, loadBp } from "@/lib/fmdb/bp-store";
import { pushStatus } from "@/lib/fmdb/push-server";
import {
  addDays,
  BP_MAX_DAYS,
  bpLastDay,
  bpPhase,
  bpSummary,
  parseBpTracking,
  type BpAverage,
  type BpReading,
  type BpTracking,
} from "@/lib/fmdb/bp-tracking";

type Fail = { ok: false; error: string };

function read(clientId: string): { file: string; doc: Record<string, unknown> } | null {
  const dir = /^[a-z0-9][a-z0-9-]{0,63}$/i.test(clientId) ? clientDir(clientId) : null;
  if (!dir) return null;
  const file = path.join(dir, "client.yaml");
  try {
    return { file, doc: (yaml.load(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown> };
  } catch {
    return null;
  }
}

function write(clientId: string, c: { file: string; doc: Record<string, unknown> }, t: BpTracking) {
  c.doc.bp_tracking = { ...t };
  const tmp = `${c.file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, dumpYaml(c.doc, { noRefs: true, sortKeys: false }), "utf8");
  fs.renameSync(tmp, c.file);
  revalidatePath(`/clients-v2/${clientId}/analyse`);
}

export interface BpPanelData {
  ok: true;
  tracking: BpTracking | null;
  phase: "upcoming" | "running" | "finished" | null;
  lastDay: string | null;
  readings: BpReading[];
  all: BpAverage | null;
  am: BpAverage | null;
  pm: BpAverage | null;
  /** false = the client has never allowed notifications, so no reminder arrives */
  pushOn: boolean;
  hasApp: boolean;
  /** the Today card exists only on the new front */
  newFront: boolean;
}

export async function loadBpTrackingAction(clientId: string): Promise<BpPanelData | Fail> {
  const c = read(clientId);
  if (!c) return { ok: false, error: "client not found" };
  const t = parseBpTracking(c.doc.bp_tracking);
  const s = t ? bpSummary(t, loadBp(clientId)) : null;
  return {
    ok: true,
    tracking: t,
    phase: t ? bpPhase(t, clientNow(clientId).date) : null,
    lastDay: t ? bpLastDay(t) : null,
    readings: s?.readings ?? [],
    all: s?.all ?? null,
    am: s?.am ?? null,
    pm: s?.pm ?? null,
    pushOn: (await pushStatus(clientId)).enabled,
    hasApp: !!c.doc.app_token,
    newFront: c.doc.app_shell === "v2",
  };
}

export async function startBpTrackingAction(clientId: string, days: number, from: "today" | "tomorrow"): Promise<{ ok: true } | Fail> {
  const c = read(clientId);
  if (!c) return { ok: false, error: "client not found" };
  if (!c.doc.app_token) return { ok: false, error: "This client has no app link yet." };
  const today = clientNow(clientId).date;
  const old = parseBpTracking(c.doc.bp_tracking);
  if (old && bpPhase(old, today) !== "finished") return { ok: false, error: "Already running. Add days or stop it first." };
  if (!Number.isInteger(days) || days < 1 || days > BP_MAX_DAYS) return { ok: false, error: `Pick 1 to ${BP_MAX_DAYS} days.` };
  const start = from === "tomorrow" ? addDays(today, 1) : today;
  write(clientId, c, {
    id: `bpt-${start}-${randomBytes(3).toString("hex")}`,
    start,
    days,
    status: "active",
    started_at: new Date().toISOString(),
  });
  return { ok: true };
}

export async function extendBpTrackingAction(clientId: string, days: number): Promise<{ ok: true } | Fail> {
  const c = read(clientId);
  const t = c && parseBpTracking(c.doc.bp_tracking);
  if (!c || !t || bpPhase(t, clientNow(clientId).date) === "finished") return { ok: false, error: "Nothing is running to extend." };
  const next = t.days + days;
  if (!Number.isInteger(next) || days < 1 || next > BP_MAX_DAYS) return { ok: false, error: `At most ${BP_MAX_DAYS} days.` };
  write(clientId, c, { ...t, days: next });
  return { ok: true };
}

export async function endBpTrackingAction(clientId: string): Promise<{ ok: true } | Fail> {
  const c = read(clientId);
  const t = c && parseBpTracking(c.doc.bp_tracking);
  if (!c || !t) return { ok: false, error: "Nothing is running." };
  write(clientId, c, { ...t, status: "ended", ended_at: new Date().toISOString() });
  return { ok: true };
}
