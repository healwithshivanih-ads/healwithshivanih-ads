#!/usr/bin/env node
/**
 * Prepare the Calm Gut audio for the app — $0, runs on the Mac.
 *
 *   node scripts/course-audio-prepare.mjs --src <draft folder> --out <dir>
 *        [--upload-s3 <bucket> --profile <aws profile> --region ap-south-1] [--only s1,flare] [--lang hi|en]
 *
 * 1. Transcode each draft (48 kHz / ~164 kbps AAC) to 96 kbps stereo AAC,
 *    44.1 kHz, with the moov atom at the front (+faststart) so playback starts
 *    before the whole file has downloaded. ~40% smaller, which matters for
 *    "Save for offline" on a phone.
 * 2. Name it by the app's key: <out>/calm-gut/<rev>/<track>-<music|voice>.m4a
 *    (rev from src/lib/fmdb/courses.ts — bump it there when a file is replaced).
 * 3. Optionally upload to a PRIVATE bucket. Never the public marketing bucket:
 *    this script refuses any bucket name containing "public".
 *
 * Local mode (no S3): copy <out> to the server's COURSE_AUDIO_DIR instead.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]] : acc), []),
);
const SRC = args.src || path.join(process.env.HOME, "Downloads/ochre-reels/meditation-voice/gut-hypnotherapy");
const OUT = args.out;
if (!OUT) {
  console.error("--out <dir> is required");
  process.exit(2);
}

// Source files → app keys. Music drafts 2 (flare-up 3), 23 Nov 2026: the music
// 15 dB under the voice. rev must match courses.ts.
const TRACKS = [
  // 13 Dec 2026 (s1 d4; s2-s6, s8, daily d3): time to breathe at the breathing cues, about 4-5 s in and
  // 6 s out, as in s7 d4. Built by gut-hypnotherapy/pace_breaths.py; no line was re-voiced. s1 starts from
  // d3 (draft 2 with the pause noise at 4:36 and 9:28-9:35 removed).
  // s1 d5 (13 Dec 2026): d4 plus a slower count back from one to five, and the knock after "Welcome back" faded out.
  { id: "s1", rev: "d5", dir: "01-calm-belly", music: "Calm belly - session 1 (YOUR voice, with music, draft 4, breathing paced).m4a", voice: "Calm belly - session 1 (YOUR voice, voice only, draft 4, breathing paced).m4a" },
  { id: "s2", rev: "d3", dir: "02-volume-dial", music: "Turning down the volume - session 2 (with music, draft 3, breathing paced).m4a", voice: "Turning down the volume - session 2 (voice only, draft 3, breathing paced).m4a" },
  { id: "s3", rev: "d3", dir: "03-the-river", music: "The river - session 3 (with music, draft 3, breathing paced).m4a", voice: "The river - session 3 (voice only, draft 3, breathing paced).m4a" },
  { id: "s4", rev: "d3", dir: "04-soft-and-spacious", music: "Soft and spacious - session 4 (with music, draft 3, breathing paced).m4a", voice: "Soft and spacious - session 4 (voice only, draft 3, breathing paced).m4a" },
  { id: "s5", rev: "d3", dir: "05-stress-shield", music: "The stress shield - session 5 (with music, draft 3, breathing paced).m4a", voice: "The stress shield - session 5 (voice only, draft 3, breathing paced).m4a" },
  { id: "s6", rev: "d3", dir: "06-eating-with-ease", music: "Eating with ease - session 6 (with music, draft 3, breathing paced).m4a", voice: "Eating with ease - session 6 (voice only, draft 3, breathing paced).m4a" },
  // s7 d3 (12 Dec 2026): three lines re-voiced so it also works as the 2nd session (acidity focus).
  // s7 d4 (12 Dec 2026): d3 plus time to breathe after the breathing lines.
  { id: "s7", rev: "d4", dir: "07-cool-calm-chest", music: "Cool calm chest - session 7 (with music, draft 5 clone, breathing paced).m4a", voice: "Cool calm chest - session 7 (voice only, draft 5 clone, breathing paced).m4a" },
  { id: "s8", rev: "d3", dir: "08-going-forward", music: "Your calm gut going forward - session 8 (with music, draft 3, breathing paced).m4a", voice: "Your calm gut going forward - session 8 (voice only, draft 3, breathing paced).m4a" },
  { id: "daily", rev: "d3", dir: "00-daily-practice", music: "Daily practice (with music, draft 3, breathing paced).m4a", voice: "Daily practice (voice only, draft 3, breathing paced).m4a" },
  { id: "night", rev: "d2", dir: "00b-night-practice", music: "Night practice (with music, draft 2).m4a", voice: "Night practice (voice only, draft 1).m4a" },
  { id: "flare", rev: "d3", dir: "09-flare-up", music: "Flare-up (with music, draft 3).m4a", voice: "Flare-up (voice only, draft 2).m4a" },
  { id: "daily-short", rev: "d2", dir: "00c-short-daily", music: "Short daily practice (with music, draft 2).m4a", voice: "Short daily practice (voice only, draft 1).m4a" },
  // The 8 weekly intros (the readings, voiced): voice only.
  // r1 d2 (12 Dec 2026): 3.5 s to breathe out after "take one slow breath out before the first bite".
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
    n === 1
      ? { id: "r1", rev: "d2", dir: "10-weekly-readings", voice: "Week 1 reading (draft 2 breath paced).m4a" }
      : { id: `r${n}`, rev: "d1", dir: "10-weekly-readings", voice: `Week ${n} reading (draft 1).m4a` },
  ),
  // Hindi recordings (audio only; the app's screens stay English). Key: <rev>/<track>-hi-<version>.m4a.
  { id: "r1", rev: "h1", lang: "hi", dir: "10-weekly-readings", voice: "Week 1 reading (Hindi, draft 1).m4a" },
  // The rest of the course in Hindi (12 Dec 2026), the same clone, built by _hindi/hi_build.py
  // (shared blocks voiced once: warm hands, ten steps, calm place, warmth, calm cue, coming back).
  ...[
    ["s1", "01-calm-belly", "Calm belly - session 1"],
    ["s2", "02-volume-dial", "Turning down the volume - session 2"],
    ["s3", "03-the-river", "The river - session 3"],
    ["s4", "04-soft-and-spacious", "Soft and spacious - session 4"],
    ["s5", "05-stress-shield", "The stress shield - session 5"],
    ["s6", "06-eating-with-ease", "Eating with ease - session 6"],
    ["s7", "07-cool-calm-chest", "Cool calm chest - session 7"],
    ["s8", "08-going-forward", "Your calm gut going forward - session 8"],
    ["daily", "00-daily-practice", "Daily practice"],
    ["daily-short", "00c-short-daily", "Short daily practice"],
    ["night", "00b-night-practice", "Night practice"],
    ["flare", "09-flare-up", "Flare-up"],
  ].map(([id, dir, name]) => ({ id, rev: "h1", lang: "hi", dir, music: `${name} (Hindi, with music, draft 1).m4a`, voice: `${name} (Hindi, voice only, draft 1).m4a` })),
  ...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `r${n}`, rev: "h1", lang: "hi", dir: "10-weekly-readings", voice: `Week ${n} reading (Hindi, draft 1).m4a` })),
];

const only = typeof args.only === "string" ? new Set(args.only.split(",")) : null;
const lang = typeof args.lang === "string" ? args.lang : null;
const bucket = typeof args["upload-s3"] === "string" ? args["upload-s3"] : null;
if (bucket && /public/i.test(bucket)) {
  console.error(`Refusing to upload paid audio to "${bucket}": it looks like a public bucket.`);
  process.exit(2);
}

let n = 0;
for (const t of TRACKS) {
  if (only && !only.has(t.id)) continue;
  if (lang && (t.lang ?? "en") !== lang) continue;
  for (const v of ["music", "voice"].filter((x) => t[x])) {
    const src = path.join(SRC, t.dir, t[v]);
    if (!fs.existsSync(src)) {
      console.error(`missing: ${src}`);
      process.exitCode = 1;
      continue;
    }
    const key = `calm-gut/${t.rev}/${t.id}${t.lang ? `-${t.lang}` : ""}-${v}.m4a`;
    const dest = path.join(OUT, key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-vn", "-map_metadata", "-1", "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", dest]);
    const mb = (fs.statSync(dest).size / 1e6).toFixed(1);
    console.log(`${key}  ${mb} MB`);
    if (bucket) {
      const prof = [
        ...(typeof args.profile === "string" ? ["--profile", args.profile] : []),
        "--region",
        typeof args.region === "string" ? args.region : "ap-south-1",
      ];
      execFileSync("aws", ["s3", "cp", dest, `s3://${bucket}/${key}`, "--content-type", "audio/mp4", "--cache-control", "private, max-age=3600", "--sse", "AES256", ...prof], { stdio: "inherit" });
    }
    n++;
  }
}
console.log(`${n} files ready in ${OUT}${bucket ? ` and uploaded to s3://${bucket}` : ""}`);
