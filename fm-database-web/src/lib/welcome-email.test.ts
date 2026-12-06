import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import {
  buildWelcomeEmailHtml,
  welcomeEmailSubject,
  welcomeShotsFor,
  welcomeVariantFor,
  type WelcomeVariant,
} from "./welcome-email";

const URL_ = "https://example.test/app/tok123";
const cids = (html: string) => [...html.matchAll(/src="cid:([^"]+)"/g)].map((m) => m[1]).sort();

describe("which welcome a client gets", () => {
  it("a client on the new front always gets the new front's guide", () => {
    expect(welcomeVariantFor("welcome", true)).toBe("sequoya");
    expect(welcomeVariantFor("transition", true)).toBe("sequoya");
  });
  it("everyone else gets what was asked for", () => {
    expect(welcomeVariantFor("welcome", false)).toBe("welcome");
    expect(welcomeVariantFor("transition", false)).toBe("transition");
  });
});

describe("every screenshot a body shows is attached, and the file exists", () => {
  for (const v of ["welcome", "transition", "sequoya"] as WelcomeVariant[]) {
    it(v, () => {
      const html = buildWelcomeEmailHtml("Asha", URL_, v);
      const shots = welcomeShotsFor(v);
      const attached = new Set(shots.map((s) => s.cid));
      for (const c of cids(html)) expect(attached.has(c)).toBe(true);
      for (const s of shots) {
        expect(fs.existsSync(path.join(process.cwd(), "public", "welcome", s.file))).toBe(true);
      }
    });
  }
});

describe("the new front's welcome (Sequoya)", () => {
  const html = buildWelcomeEmailHtml("Asha", URL_, "sequoya");

  it("names Sequoya and the client, and links their app", () => {
    expect(welcomeEmailSubject("Asha", "sequoya")).toContain("Sequoya");
    expect(html).toContain("Welcome to Sequoya");
    expect(html).toContain("Dear Asha,");
    expect(html).toContain(`href="${URL_}"`);
  });

  it("describes the new front's four tabs, not the old app", () => {
    for (const t of ["Today", "Practices", "Coach", "Everything"]) expect(html).toContain(`>${t}</h2>`);
    expect(html).toContain("Tab 4 of 4");
    expect(html).not.toMatch(/Ochre Tree|five tabs|Tab 5 of 5|Progress tab|blossom/i);
    expect(html).not.toContain("cid:tree");
  });

  it('says "your coach" in the body; the name is only in the sign-off', () => {
    expect(html.match(/Shivani/g)?.length).toBe(1);
    expect(html).toMatch(/message your coach/i);
  });

  it("escapes the first name", () => {
    expect(buildWelcomeEmailHtml("<b>x</b>", URL_, "sequoya")).toContain("Dear &lt;b&gt;x&lt;/b&gt;,");
  });
});

describe("today's app keeps its own welcome", () => {
  it("is unchanged in shape", () => {
    const html = buildWelcomeEmailHtml("Asha", URL_);
    expect(html).toContain("Welcome to your Ochre Tree");
    expect(html).toContain("Tab 5 of 5");
    expect(welcomeEmailSubject("Asha")).toBe("Welcome to your Ochre Tree, Asha — your app guide");
  });
});
