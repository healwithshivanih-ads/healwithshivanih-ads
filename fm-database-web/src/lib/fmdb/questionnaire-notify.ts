/**
 * Tell the coach a questionnaire came in, by email and push, from wherever it
 * was submitted (Fly, which has the Gmail secrets). Both are best-effort.
 *
 * The coach works from mail and chat, not the dashboard (13 Dec 2026), so the
 * mail carries the score and what it asks for. The subject and the push stay
 * discreet: they show on a lock screen. An answer above 0 on the self-harm item
 * comes as its own urgent mail, so it can never read as one more form.
 */
import { loadClientById } from "./loader-extras";
import { sendPushToCoach } from "./coach-push";
import { bandOf, isCrisis, nextStep, QUESTIONNAIRES, totalOf, type QuestionnaireKind } from "./questionnaires";

function coachBase(): string {
  return (process.env.COACH_PUBLIC_URL || "https://fmcoach.shivanihari.com").replace(/\/$/, "");
}

/** Pure, so it can be tested. */
export function questionnaireNotice(
  name: string,
  clientId: string,
  kind: QuestionnaireKind,
  answers: readonly number[],
  saved: boolean,
  base = coachBase(),
): { subject: string; text: string; title: string; body: string } {
  const first = name.split(" ")[0] || name;
  const q = QUESTIONNAIRES[kind];
  const total = totalOf(answers);
  const band = bandOf(kind, total);
  const score = `Score: ${total} of ${q.items.length * (q.options.length - 1)}, ${band.label.toLowerCase()}. ${nextStep(kind, answers)}`;
  const link = `${base}/clients-v2/${clientId}/analyse#questionnaires`;
  const lost = saved ? "" : "\n\nThe answers could not be saved, so they are not on the record. Ask for them when you speak.";
  return isCrisis(kind, answers)
    ? {
        subject: `URGENT: please call ${first} today`,
        text: `${name} answered the mood check and said yes, at least on some days, to thoughts of being better off dead or of self-harm.\n\nPlease speak to them today. Do not leave them alone if they seem at risk: 112, or the nearest hospital. Tele-MANAS, 14416, is free and open 24 hours. The app has shown them the same numbers.\n\n${score}${lost}\n\n${link}`,
        title: `Please call ${first} today`,
        body: "Their mood check needs you now.",
      }
    : {
        subject: `${first} filled in the mood check`,
        text: `${name} has answered.\n\n${score}\n\nTo go through it, ask Claude about ${first} in chat. Every answer is also here: ${link}`,
        title: first,
        body: "Filled in the mood check",
      };
}

export async function notifyCoachOfQuestionnaire(
  clientId: string,
  kind: QuestionnaireKind,
  answers: readonly number[],
  saved: boolean,
): Promise<{ email: boolean; push: boolean }> {
  let name = clientId;
  try {
    const c = (await loadClientById(clientId)) as { display_name?: string } | null;
    if (c?.display_name) name = c.display_name;
  } catch {
    /* a client code still beats no notice */
  }
  const crisis = isCrisis(kind, answers);
  const n = questionnaireNotice(name, clientId, kind, answers, saved);
  const mail = async (): Promise<boolean> => {
    const user = process.env.GMAIL_USER;
    const pass = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
    if (!user || !pass) return false;
    const nodemailer = await import("nodemailer");
    await nodemailer.default.createTransport({ service: "gmail", auth: { user, pass } }).sendMail({
      from: `${process.env.COACH_NAME || "Shivani Hari"} <${user}>`,
      to: process.env.COACH_DIGEST_EMAIL || user,
      subject: n.subject,
      text: n.text,
      ...(crisis ? { priority: "high" as const } : {}),
    });
    return true;
  };
  const push = async (): Promise<boolean> =>
    (await sendPushToCoach({ title: n.title, body: n.body, url: `/m/clients/${clientId}`, tag: `questionnaire-${clientId}` })).sent > 0;
  const [e, p] = await Promise.allSettled([mail(), push()]);
  for (const r of [e, p]) if (r.status === "rejected") console.error("[questionnaire-notify]", (r.reason as Error)?.message);
  const out = { email: e.status === "fulfilled" && e.value, push: p.status === "fulfilled" && p.value };
  if (crisis && !out.email && !out.push) console.error("[questionnaire-notify] URGENT notice reached nobody:", clientId);
  return out;
}
