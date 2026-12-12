/**
 * The Calm Gut app's icons ("still water", picked 11 Dec 2026) must exist,
 * be the size the manifest claims, and be reachable on Fly — a file outside
 * PUBLIC_PATH_PREFIXES 404s there and the installed app shows a blank tile.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isPublicPath } from "./middleware-policy";

const PUBLIC = path.resolve(__dirname, "../../../public");

function pngSize(file: string): [number, number] {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe("Calm Gut app icons", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(PUBLIC, "ochre-app/calm-gut.webmanifest"), "utf8"),
  ) as { icons: { src: string; sizes: string; purpose?: string }[] };

  it("every manifest icon exists, matches its size and is public on Fly", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/ochre-app/calm-gut/")).toBe(true);
      expect(isPublicPath(icon.src)).toBe(true);
      const [w, h] = pngSize(path.join(PUBLIC, icon.src));
      expect(`${w}x${h}`).toBe(icon.sizes);
    }
  });

  it("has a maskable icon for Android launchers and the Play build", () => {
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("ships the iOS, favicon and Play Store sizes", () => {
    const want: Record<string, number> = {
      "apple-touch-icon.png": 180,
      "favicon-32.png": 32,
      "play-store-icon-512.png": 512,
    };
    for (const [name, size] of Object.entries(want)) {
      const src = `/ochre-app/calm-gut/${name}`;
      expect(isPublicPath(src)).toBe(true);
      expect(pngSize(path.join(PUBLIC, src))).toEqual([size, size]);
    }
  });
});

describe("Calm Gut store app", () => {
  it("the Play manifest starts at the sign-in and its icons are public", () => {
    const m = JSON.parse(fs.readFileSync(path.join(PUBLIC, "ochre-app/calm-gut-play.webmanifest"), "utf8")) as {
      start_url: string;
      icons: { src: string }[];
    };
    expect(m.start_url).toBe("/app/calm-gut");
    expect(isPublicPath(m.start_url)).toBe(true);
    for (const i of m.icons) expect(isPublicPath(i.src)).toBe(true);
  });

  it("Android's ownership file is reachable on Fly", () => {
    expect(isPublicPath("/.well-known/assetlinks.json")).toBe(true);
    expect(isPublicPath("/.well-known/other.json")).toBe(false);
  });
});

describe("Android ownership file", () => {
  it("names the Calm Gut package with Play's app-signing key", () => {
    const links = JSON.parse(fs.readFileSync(path.join(PUBLIC, ".well-known/assetlinks.json"), "utf8")) as {
      target: { package_name: string; sha256_cert_fingerprints: string[] };
    }[];
    const t = links[0].target;
    expect(t.package_name).toBe("com.theochretree.calmgut");
    // Play App Signing key (Play Console → App signing, 11 Dec 2026)
    expect(t.sha256_cert_fingerprints).toContain(
      "0B:43:51:C3:0B:15:F2:97:B5:7C:5E:95:BF:3E:36:0C:F4:7A:C6:40:ED:4C:AE:93:6A:4D:04:96:8F:B6:1B:73",
    );
    for (const f of t.sha256_cert_fingerprints) expect(f).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
});

describe("Calm Gut store app pages (Google Play rules)", () => {
  const APP = path.resolve(__dirname, "../../app/app/calm-gut");
  it("the sign-in and the in-app join never point people to pay outside Google Play", () => {
    // Since 11 Dec 2026 the app sells the course through Google Play billing
    // (play-join.tsx). The price shown is Google's own (getDetails), never a
    // typed-in rupee figure, and nothing links to the website or Razorpay.
    for (const f of ["course-sign-in.tsx", "play-join.tsx"]) {
      const src = fs.readFileSync(path.join(APP, f), "utf8");
      expect(src, f).not.toMatch(/Not joined|₹|razorpay|join (it )?(at|on) |www\.theochretree|grow\.theochretree|\/calm-gut\/join/i);
    }
  });
  it("the in-app join pays only with Google Play billing, after the safety check", () => {
    const src = fs.readFileSync(path.join(APP, "play-join.tsx"), "utf8");
    expect(src).toMatch(/supportedMethods: PLAY_BILLING_METHOD/);
    expect(src).toMatch(/evaluateScreen\(/);
    // The pay button is only reachable when the screen allows it.
    expect(src).toMatch(/disabled=\{[^}]*!result\.mayContinue/);
  });
  it("the privacy and delete-your-data pages exist and are public on Fly", () => {
    for (const p of ["privacy", "delete"]) {
      expect(fs.existsSync(path.join(APP, p, "page.tsx"))).toBe(true);
      expect(isPublicPath(`/app/calm-gut/${p}`)).toBe(true);
    }
  });
});

