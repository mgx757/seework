import { CUT_GAVE_UP_NOTICE, CUT_RESUMED_NOTICE } from "@seework/shared";
import { clip } from "./log.js";
import type { Session } from "./session.js";
import { startWork } from "./sessionLimit.js";
import type { SessionMeta } from "./store.js";
import { boardOf, type Board } from "./taskBoards.js";
import { readTasks, taskSessions } from "./tasks.js";

/**
 * المهمة اللي انقطعت وهي تعمل (انقفل SeeWork أو طاح): تكمل لحالها بعد إعادة التشغيل، في محادثتها ونسختها نفسها.
 * المحادثات العادية ما تكمل لحالها: صاحبها قدامها ويقرر. الدور (taskQueue.ts) هو اللي يبدأها، فحد «أقصى مهام» ينطبق.
 * الإكمال رسالة عادية للمحرّك: نفس الموافقات، ونفس سقف الوقت والتكلفة محسوب من قبل الانقطاع.
 */
export type Cut =
  /** الدور كان شغّال */
  | { kind: "turn" }
  /** انربطت المحادثة بالمهمة ورسالتها الأولى ما انرسلت بعد */
  | { kind: "first"; text: string }
  /** الرسالة الأولى كانت تنتظر تثبيت الحزم */
  | { kind: "queue" };

/** مرات الإكمال ورا بعض بدون دور ينجح: لو المهمة نفسها هي اللي تطيّح SeeWork ما ندور في حلقة */
export const MAX_CUT_RESUMES = 3;
const MAX_REQUEST_CHARS = 8_000;

/** وش انقطع في جلسة محفوظة؛ null = ما فيه شي، أو المستخدم هو اللي أوقفها */
export function cutFrom(saved: SessionMeta, hasMessages: () => boolean): Cut | null {
  const was = saved.cut;
  if (was?.kind === "first" && typeof was.text === "string") return hasMessages() ? { kind: "turn" } : { kind: "first", text: was.text };
  if (was?.kind === "turn" || was?.kind === "queue") return { kind: was.kind };
  if (saved.status === "running" || saved.status === "awaiting-approval" || saved.status === "awaiting-answer") return saved.halted ? null : { kind: "turn" };
  if (saved.queue?.length && !saved.queuePaused && !hasMessages()) return { kind: "queue" };
  return null;
}

/** ما عاد لها إكمال (المستخدم أوقفها أو أرسل رسالة أو شالها من الدور) */
export function dropCut(s: Session) {
  if (!s.cut) return;
  s.cut = null;
  s.saveMeta();
}

const cutTask = (s: Session) => {
  const board = boardOf(s);
  return { board, task: readTasks(board.scope).find((t) => !t.doneAt && taskSessions(t).includes(s.id)) };
};

/** لسا تنتظر إكمالها: مهمتها موجودة وما «تمت»، ونسختها موجودة وما اندمجت */
export const cutAlive = (s: Session): boolean => !!s.cut && !s.closed && !s.busy && !s.unusable && s.workspace.state !== "merged" && !!cutTask(s).task;

/** مرة عند التشغيل: محادثات المهام المقطوعة بترتيبها، وغيرها يبقى «انقطع» وينتظر المستخدم */
export function cutTasks(sessions: Iterable<Session>): { session: Session; board: Board; task: string }[] {
  const out = [];
  for (const s of sessions) {
    if (!s.cut) continue;
    if (!cutAlive(s)) dropCut(s);
    else out.push({ session: s, board: boardOf(s), task: cutTask(s).task!.id });
  }
  return out.sort((a, b) => a.session.lastActivity - b.session.lastActivity);
}

/** آخر طلب من المستخدم ومعه التوجيهات اللي بعده: محرّك ضاعت جلسته أو تلخّص سياقه يحتاجه */
function lastRequest(s: Session): string {
  const asked = s.allEvents().flatMap((e) => (e.type === "user-text" ? [e] : []));
  const from = asked.map((e) => !e.steered).lastIndexOf(true);
  return clip(asked.slice(Math.max(0, from)).map((e) => [e.text, ...(e.files ?? []).map((f) => `[${f.name}] ${f.path}`)].join("\n")).join("\n\n"), MAX_REQUEST_CHARS);
}

/** بلغة الطلب: النموذج يرد بلغة آخر رسالة وصلته */
export const cutPrompt = (request: string) =>
  request && !/[\u0600-\u06ff]{2}/.test(request)
    ? `SeeWork restarted while you were working, so your last turn was cut off. Continue the last request from where you stopped:
- Check the state of the files first, don't redo what is finished, and check the edits you made before the cut.
- Commands and processes that were running have stopped. Don't repeat one with an effect outside the folder (deploy, push, send) before you make sure it didn't complete.
- Any approval or question that was waiting for the user was cancelled. Ask again if you still need it.

The user's last request:
${request}`
    : `أُعيد تشغيل SeeWork وأنت تعمل، فانقطع دورك السابق. أكمل آخر طلب من حيث توقفت:
- تأكد أولاً من حالة الملفات، ولا تُعد ما اكتمل، وافحص ما عدّلته قبل الانقطاع.
- الأوامر والعمليات التي كانت تعمل توقفت. أمر له أثر خارج المجلد (نشر أو رفع أو إرسال) لا تكرره قبل أن تتأكد أنه لم يكتمل.
- أي موافقة أو سؤال كان ينتظر المستخدم أُلغي. اطلبه من جديد إذا احتجته.${request ? `\n\nآخر طلب من المستخدم:\n${request}` : ""}`;

/** وصل دورها. الفشل ينكتب في محادثتها مثل أي رسالة ما انرسلت */
export async function resumeCut(s: Session): Promise<void> {
  const { cut } = s;
  if (!cut || s.closed) return;
  if (s.cutTries >= MAX_CUT_RESUMES) {
    dropCut(s);
    s.publish({ type: "notice", sessionId: s.id, warn: true, text: CUT_GAVE_UP_NOTICE });
    return;
  }
  s.cutTries++;
  if (cut.kind !== "turn") {
    s.cut = null;
    s.log.info("إرسال أول رسالة لمهمة انقطعت قبل أن تبدأ");
    // من القائمة: فشل الإرسال يرجعها مكانها وينكتب سببه
    if (cut.kind === "first") s.requeue(cut.text, [], false);
    else s.queueChanged();
    s.queuePaused = false;
    s.drainQueue();
    return;
  }
  try {
    // جلسة ثانية فوّضت في نفس المجلد ووكيلها يكتب فيه الحين
    const holder = s.delegationDeps?.lock.holder(s.cwd);
    const problem =
      s.unusable ?? s.workspaceOpBlock ?? (holder && holder.id !== s.id ? `جلسة «${holder.label()}» فوّضت مهمة في المجلد نفسه ووكيلها الفرعي قيد التشغيل.` : null) ?? s.adapter.blocked?.() ?? (await s.adapter.preflight?.()) ?? null;
    // المستخدم أرسل رسالة أو أوقف أو انقفلت الجلسة ونحن نفحص: رسالته هي اللي تكمّل
    if (s.closed || s.cut !== cut) return;
    if (s.busy || s.inFlight) return dropCut(s);
    if (problem) throw new Error(problem);
    s.cut = null;
    s.log.info("متابعة مهمة انقطعت بسبب إعادة التشغيل", { data: { attempt: s.cutTries } });
    s.publish({ type: "notice", sessionId: s.id, text: CUT_RESUMED_NOTICE });
    s.turnStartedAt = Date.now();
    s.turnFailed = false;
    s.stopRequested = false;
    s.networkTotal = 0;
    s.turnKind = s.workKind;
    startWork(s, true);
    if (s.work && s.cutWork) Object.assign(s.work, s.cutWork);
    s.cutWork = null;
    s.setStatus("running");
    s.adapter.send(cutPrompt(lastRequest(s)), []);
  } catch (err) {
    if (s.closed) return;
    s.cut = null;
    s.turnStartedAt = null;
    s.log.warn("لم تكتمل المهمة المقطوعة", { err });
    s.publish({ type: "error", sessionId: s.id, message: (err as Error).message, engineFailure: true });
    s.setStatus("error");
  }
}
