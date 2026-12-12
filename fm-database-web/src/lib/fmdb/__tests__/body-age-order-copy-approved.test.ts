import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The order page wording was approved by Shivani on 21 Nov 2026, word for word (India-only and visit wording re-approved 12 Dec 2026). This pins the file that holds
 * it. If this fails you changed a sentence a buyer reads (or a comment in that file): show her the exact change,
 * and only after her own yes replace the fingerprint below (shasum -a 256 on the file).
 */
const APPROVED_SHA256 = "bdda59928fd8962d9c9bcb41f393ec50751fbe1da1ca426aa1e01bd9d4623440";

describe("body age order page wording", () => {
  it("is the wording Shivani approved", () => {
    const file = path.join(process.cwd(), "src/app/order/body-age/order-copy.ts");
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    expect(sha).toBe(APPROVED_SHA256);
  });
});
