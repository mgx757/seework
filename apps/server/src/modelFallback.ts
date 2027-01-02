import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ANY_FREE_MODEL, MAX_FALLBACK_USD, type FallbackState } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";
import { autoTargets, chatTargets, ProviderError, type ChatTarget } from "./providers.js";

/**
 * النموذج البديل لمحرّك HUOM: لما يتعذّر النموذج المختار (مشغول، أو خلصت حصته أو رصيده، أو مقفول) يكمل الدور بغيره.
 * المستخدم هو اللي يحدده. والمدفوع ما يشتغل إلا بسقف يومي كتبه بيده، ومن مزوّد يعلن تكلفة كل رد (OpenRouter):
 * بدون التكلفة ما نقدر نطبّق السقف. المصروف محفوظ، فإعادة التشغيل ما تصفّره.
 */
const log = scope("server");
/** مزوّدون يرجّعون تكلفة كل رد */
const PRICED: readonly string[] = ["openrouter"];

interface Saved {
  model: string;
  dailyUsd?: number;
  day?: string;
  usd?: number;
}
const file = () => path.join(userDataDir(), "model-fallback.json");
/** اليوم بتوقيت الجهاز: «اليوم» كما يفهمه المستخدم */
const today = (now = new Date()) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
const validCap = (v: unknown): v is number => typeof v === "number" && v >= 0.01 && v <= MAX_FALLBACK_USD;

function read(): Saved {
  try {
    const r = JSON.parse(readFileSync(file(), "utf8")) as Partial<Saved>;
    return {
      model: typeof r.model === "string" ? r.model.slice(0, 300) : "",
      ...(validCap(r.dailyUsd) ? { dailyUsd: r.dailyUsd } : {}),
      ...(typeof r.day === "string" && typeof r.usd === "number" && r.usd >= 0 ? { day: r.day, usd: r.usd } : {}),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة إعداد النموذج البديل", { err });
    return { model: "" };
  }
}
function write(s: Saved) {
  mkdirSync(path.dirname(file()), { recursive: true });
  atomicWriteFileSync(file(), JSON.stringify(s));
}
const spent = (s: Saved) => (s.day === today() ? s.usd ?? 0 : 0);

export function fallbackState(): FallbackState {
  const s = read();
  return { model: s.model, ...(s.dailyUsd ? { dailyUsd: s.dailyUsd } : {}), spentUsd: spent(s) };
}

/** من صفحة المزوّدين. "" = بدون بديل */
export function saveFallback(raw: { model?: unknown; dailyUsd?: unknown }): void {
  const model = typeof raw.model === "string" ? raw.model : "";
  const { day, usd } = read();
  const kept = day !== undefined && usd !== undefined ? { day, usd } : {};
  if (!model || model === ANY_FREE_MODEL) return write({ model, ...kept });
  const t = chatTargets().get(model);
  if (!t) throw new ProviderError("النموذج غير متاح الآن. اختر نموذجاً آخر.");
  if (t.tools === false) throw new ProviderError("لا يستخدم هذا النموذج الأدوات، فلا يصلح بديلاً.");
  if (t.free) return write({ model, ...kept });
  if (!PRICED.includes(t.provider)) throw new ProviderError("لا يعلن هذا المزوّد تكلفة كل رد، فلا يمكن تطبيق السقف عليه. اختر نموذجاً من OpenRouter أو نموذجاً مجانياً.");
  if (!validCap(raw.dailyUsd)) throw new ProviderError(`اكتب السقف اليومي للبديل المدفوع، من 0.01 إلى ${MAX_FALLBACK_USD} دولار.`);
  write({ model, dailyUsd: Math.round(raw.dailyUsd * 100) / 100, ...kept });
}

/** capped = البديل مدفوع ووصل سقف اليوم */
export type Fallback = { id: string; target: ChatTarget } | "capped" | null;

/** البديل الصالح الحين. failed = نماذج تعذّرت في هذا الدور؛ min = أقل سياق يكفي */
export function fallbackFor(failed: ReadonlySet<string>, min: number): Fallback {
  const s = read();
  if (!s.model) return null;
  const all = chatTargets();
  if (s.model === ANY_FREE_MODEL) {
    const id = [...autoTargets(all, min), ...autoTargets(all)].find((x) => !failed.has(x));
    return id ? { id, target: all.get(id)! } : null;
  }
  const target = all.get(s.model);
  if (!target || failed.has(s.model) || target.tools === false) return null;
  // كان مجانياً لما اختاره وصار مدفوعاً: بدون سقف ما يشتغل
  if (!target.free && (!s.dailyUsd || !PRICED.includes(target.provider))) return null;
  return !target.free && spent(s) >= s.dailyUsd! ? "capped" : { id: s.model, target };
}

/** تكلفة رد من البديل المدفوع. undefined = ما أعلنها: نقفل بديل اليوم بدل ما يصرف بدون عدّ. يرجّع: وصل السقف؟ */
export function spendFallback(usd: number | undefined): boolean {
  const s = read();
  const total = usd === undefined ? Math.max(spent(s), s.dailyUsd ?? 0) : spent(s) + usd;
  write({ ...s, day: today(), usd: total });
  return total >= (s.dailyUsd ?? 0);
}
