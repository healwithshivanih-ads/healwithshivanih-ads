import { describe, expect, it } from "vitest";
import { bandOf, foldResults, isCrisis, openAsk, parseAnswers, parseAsk, parseResultLines, QUESTIONNAIRES, totalOf } from "./questionnaires";
import { questionnaireNotice } from "./questionnaire-notify";

const nine = (last = 0) => [2, 2, 1, 1, 0, 1, 1, 1, last];

describe("PHQ-9", () => {
  it("has nine items scored 0 to 3", () => {
    expect(QUESTIONNAIRES.phq9.items).toHaveLength(9);
    expect(QUESTIONNAIRES.phq9.options).toHaveLength(4);
  });
  it.each([[0, "Minimal"], [4, "Minimal"], [5, "Mild"], [9, "Mild"], [10, "Moderate"], [14, "Moderate"], [15, "Moderately severe"], [19, "Moderately severe"], [20, "Severe"], [27, "Severe"]])(
    "%i is %s",
    (n, label) => expect(bandOf("phq9", n).label).toBe(label),
  );
  it("refuses a gap, a wrong length and a number out of range", () => {
    for (const bad of [[1, 2], [...nine().slice(0, 8), null], [...nine().slice(0, 8), 4], [...nine().slice(0, 8), 1.5], "0,0", null]) {
      expect(parseAnswers("phq9", bad)).toBeNull();
    }
    expect(totalOf(parseAnswers("phq9", nine())!)).toBe(9);
  });
  it("question 9 alone is a crisis, even on an unfinished form", () => {
    expect(isCrisis("phq9", [0, 0, 0, 0, 0, 0, 0, 0, 1])).toBe(true);
    expect(isCrisis("phq9", [null, null, null, null, null, null, null, null, 2])).toBe(true);
    expect(isCrisis("phq9", [3, 3, 3, 3, 3, 3, 3, 3, 0])).toBe(false);
  });
});

it("an ask is open until it is answered or taken back; a torn line hides nothing", () => {
  const ask = parseAsk({ id: "qa-1", kind: "phq9", status: "open", asked_at: new Date("2026-12-13T05:00:00Z") })!;
  expect(openAsk(ask, [])).toEqual(ask);
  const row = { id: "r1", ask_id: "qa-1", kind: "phq9", date: "2026-12-13", answers: nine(), difficulty: 1, by: "client", ts: "1" };
  const rows = foldResults(parseResultLines(`{"torn\n${JSON.stringify(row)}\n${JSON.stringify(row)}\n`));
  expect(rows).toHaveLength(1);
  expect(openAsk(ask, rows)).toBeNull();
  expect(openAsk({ ...ask, status: "stopped" }, [])).toBeNull();
  expect(parseAsk({ id: "x", kind: "other" })).toBeNull();
});

describe("the coach's notice", () => {
  it("an ordinary one: score in the mail, nothing private in the subject or on the lock screen", () => {
    const n = questionnaireNotice("Asha Rao", "cl-1", "phq9", nine(), true, "https://x");
    expect(n.text).toContain("Score: 9 of 27, mild");
    expect(`${n.subject} ${n.title} ${n.body}`).not.toMatch(/9|mild|depress/i);
  });
  it("question 9: urgent, names the helpline, and says when nothing was saved", () => {
    const n = questionnaireNotice("Asha Rao", "cl-1", "phq9", nine(1), false, "https://x");
    expect(n.subject).toBe("URGENT: please call Asha today");
    expect(n.text).toContain("14416");
    expect(n.text).toContain("could not be saved");
    expect(questionnaireNotice("A", "cl-1", "phq9", [0, 0, 0, 0, 0, 0, 0, 0, 1], true).text).not.toContain("Nothing more");
    expect(`${n.title} ${n.body}`).not.toMatch(/harm|dead/i);
  });
});
