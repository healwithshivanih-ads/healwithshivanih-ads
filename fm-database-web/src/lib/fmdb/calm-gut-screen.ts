/**
 * Calm Gut's 12-question safety check, for the in-app join (Google Play
 * payment, play-billing.ts). Nobody pays for the course in the app without
 * passing it, exactly as on the website.
 *
 * SOURCE OF TRUTH: ochre-funnel `lib/calm-gut/config.ts` (CALM_GUT_SCREEN,
 * SCREEN_OUTCOME_TEXT, evaluateScreen, istDate, screenIsFresh), wording from
 * the 22 Nov 2026 persona panel. This is a copy, kept word for word except
 * for one website-only sentence: the website holds a visitor's price for 30
 * days ("Your price is held for 30 days"); the app has no price hold, so its
 * cards end "come back" instead. Change the wording there first, then here;
 * calm-gut-screen.test.ts pins the questions, the order and the crisis rule.
 *
 * Answers stay on the phone. The server gets only { passed: true, on: <IST
 * date> }, and refuses a purchase without a fresh one.
 */

export interface ScreenQuestion {
  id: string;
  part: "A" | "B";
  q: string;
  /** What a yes shows: why it matters, and what to do next. */
  card: string;
  /** 10b — thoughts of self-harm: the crisis card, Tele-MANAS, no price line. */
  crisis?: boolean;
}

const BACK = "Once your doctor has checked, come back.";

export const CALM_GUT_SCREEN: ScreenQuestion[] = [
  {
    id: "blood",
    part: "A",
    q: "Have you seen blood in your stools, or been told you are anaemic?",
    card: `Blood in your stools, or being told you're anaemic, needs a doctor to find the cause first. Often it's something simple, like piles, but it should always be checked. Your doctor may suggest a blood test or a stool test. ${BACK}`,
  },
  {
    id: "weight",
    part: "A",
    q: "Have you lost weight without trying?",
    card: `Losing weight without trying needs a doctor's check before a course like this. Usually that starts with a few blood tests. Most often there's a simple reason, but it's worth finding. ${BACK}`,
  },
  {
    id: "fever",
    part: "A",
    q: "Do you have a fever along with your gut symptoms?",
    card: `A fever with gut symptoms can mean an infection or inflammation, which a doctor should look at first. ${BACK}`,
  },
  {
    id: "night",
    part: "A",
    q: "Does pain or diarrhoea wake you at night, or are your symptoms getting steadily worse?",
    card: `Pain or diarrhoea that wakes you, or symptoms that keep getting worse, are worth a doctor's check before you start. Tell them what wakes you and since when. ${BACK}`,
  },
  {
    id: "family",
    part: "A",
    q: "Has a parent, brother or sister had bowel cancer?",
    card: `With bowel cancer in a parent, brother or sister, your doctor may want to check you, or start screening earlier than usual. It's a quick conversation worth having first. ${BACK}`,
  },
  {
    id: "after50",
    part: "A",
    q: "Are your symptoms new, or clearly different, since you turned 50?",
    card: `Gut symptoms that are new or clearly different after 50 deserve a quick check first. Most often it's something simple, but it's worth ruling out. ${BACK}`,
  },
  {
    id: "bloat50",
    part: "A",
    q: "Women over 50: have you been bloated on more than 12 days a month, or for more than a month?",
    card: `Bloating on most days, especially if it's new after 50, deserves a quick check first. Usually that's a pelvic ultrasound and a blood test (including CA-125). Most often it's something simple, but it's worth ruling out. ${BACK}`,
  },
  {
    id: "swallow",
    part: "A",
    q: "Do you have trouble or pain swallowing, vomiting, black stools, or a lump in your belly?",
    card: `Trouble or pain swallowing, vomiting, black stools or a lump in your belly need a doctor to see you first, and soon. ${BACK}`,
  },
  {
    id: "chest",
    part: "A",
    q: "Do you get chest pain or breathlessness when you exert yourself, along with acidity?",
    card: `Chest pain or breathlessness when you exert yourself can come from the heart, even when it feels like acidity. Please see a doctor before starting. If the pain is severe or happening now, get urgent medical help. ${BACK}`,
  },
  {
    id: "mental",
    part: "B",
    q: "Have you been diagnosed with psychosis, bipolar disorder, a dissociative condition or severe depression?",
    card: "Hypnotherapy recordings can bring up strong feelings, so with one of these, please check with your doctor or therapist first. If they're happy for you to use relaxation recordings, come back.",
  },
  {
    id: "selfharm",
    part: "B",
    q: "Are you having thoughts of harming yourself?",
    card: "Thank you for telling us. You don't have to carry this alone. Please call Tele-MANAS on 14416: it's free, open 24 hours, and you can talk in your own language. If you feel you might act on these thoughts, call 112 or go to the nearest hospital now. Calm Gut can wait until you've spoken with your doctor or therapist.",
    crisis: true,
  },
  {
    id: "epilepsy",
    part: "B",
    q: "Do you have epilepsy?",
    card: "With epilepsy, please check with your doctor before starting deep relaxation recordings. Most people are fine, and your doctor knows your seizures best. Once they say it's fine, come back.",
  },
];

export const SCREEN_OUTCOME_TEXT = {
  A: { tick: "My doctor has checked these symptoms" },
  B: { tick: "My doctor or therapist has checked these symptoms" },
  /** Under part B's questions. */
  partBNote: "Anxiety or low mood on their own are fine. Many people use Calm Gut for stress.",
} as const;

/** The on-screen safety text (approved wording, 22 Nov 2026). */
export const CALM_GUT_SAFETY_TEXT =
  "Listen only when you can safely close your eyes: never while driving, cooking or bathing, and not while you're the only adult with a child who is awake. Listening while your baby sleeps nearby and you're lying down is fine. This does not replace a diagnosis or your medicine. Blood in stools, weight loss without trying, symptoms that wake you at night, or new or clearly changed symptoms after 50 mean seeing a doctor first.";

export interface ScreenResult {
  complete: boolean;
  partA: boolean;
  partB: boolean;
  /** 10b answered yes: the crisis card shows and the visit ends. */
  crisis: boolean;
  flagged: ScreenQuestion[];
  /** All answered, every flagged part ticked, and NOT the crisis answer. */
  mayContinue: boolean;
}

/** `answers[i]` answers CALM_GUT_SCREEN[i]; `ticks` are the "has checked" boxes. */
export function evaluateScreen(
  answers: Record<number, boolean>,
  ticks: { A?: boolean; B?: boolean } = {},
): ScreenResult {
  const complete = CALM_GUT_SCREEN.every((_, i) => typeof answers[i] === "boolean");
  const flagged = CALM_GUT_SCREEN.filter((_, i) => answers[i] === true);
  const partA = flagged.some((q) => q.part === "A");
  const partB = flagged.some((q) => q.part === "B");
  const crisis = flagged.some((q) => q.crisis === true);
  const mayContinue = complete && !crisis && (!partA || ticks.A === true) && (!partB || ticks.B === true);
  return { complete, partA, partB, crisis, flagged, mayContinue };
}

/** "YYYY-MM-DD" in IST: the screen date and the course start day. */
export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Today or yesterday (IST): a stale "passed" from a cached page is not a screen. */
export function screenIsFresh(on: unknown, now: Date = new Date()): boolean {
  if (typeof on !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(on)) return false;
  return on === istDate(now) || on === istDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
}
