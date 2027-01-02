/**
 * مزوّدو النماذج: من وين تجي النماذج، بمعزل عن المحرّك اللي يشغّلها.
 *   cloud  = خدمة نعرف عنوانها، تحتاج مفتاحاً بس
 *   local  = خادم نماذج على هذا الجهاز، ينكتشف لحاله
 *   custom = أي خادم متوافق مع واجهة OpenAI، عنوانه من المستخدم
 */
export type ProviderKind = "cloud" | "local" | "custom";

export interface ProviderModel {
  id: string;
  name: string;
  /** طول السياق بالتوكن: المحمّل به فعلاً لو معروف، وإلا أقصى ما يدعمه النموذج */
  context?: number;
  /** false = محفوظ على الجهاز وما هو محمّل؛ undefined = الخادم ما يقول */
  loaded?: boolean;
  /** يستخدم الأدوات؛ undefined = الخادم ما يقول */
  tools?: boolean;
  /** يرى الصور؛ undefined = الخادم ما يقول */
  vision?: boolean;
  free?: true;
}

export interface ModelProvider {
  id: string;
  name: string;
  kind: ProviderKind;
  /** عنوان المخصص؛ لغيره عنوان الخادم المحلي للعرض */
  baseUrl?: string;
  keySaved: boolean;
  /** off = ما هو مفعّل (بدون مفتاح، أو خادمه المحلي مقفول)؛ checking = ما وصل رده بعد */
  state: "off" | "checking" | "ok" | "error";
  error?: string;
  models: ProviderModel[];
  quota?: ProviderQuota;
}

/** المتبقي من الحصة كما أعلنه المزوّد نفسه؛ اللي ما يعلنه ما نخمّنه */
export interface ProviderQuota {
  /** طلبات اليوم (في OpenRouter: للنماذج المجانية بس) */
  requests?: { left: number; limit: number };
  /** توكنات الدقيقة الحالية */
  tokens?: { left: number; limit: number };
  /** سقف الإنفاق على المفتاح نفسه بالدولار، ومتى يتجدد */
  keyUsd?: { left: number; limit: number; reset?: "daily" | "weekly" | "monthly" };
  /** المصروف اليوم بهذا المفتاح بالدولار */
  todayUsd?: number;
  at: number;
}

/** النموذج البديل: "" = بدون، و"free" = أي نموذج مجاني أو محلي متاح */
export const ANY_FREE_MODEL = "free";
export const MAX_FALLBACK_USD = 100;
export interface FallbackState {
  model: string;
  /** سقف البديل المدفوع في اليوم */
  dailyUsd?: number;
  /** ما صُرف عليه اليوم */
  spentUsd: number;
}

/** المخصص: يبدأ بهذا حتى ما يصادم اسم مزوّد يعرفه المحرّك */
export const CUSTOM_PROVIDER_PREFIX = "sw-";
export const MAX_CUSTOM_PROVIDERS = 12;
export const MAX_PROVIDER_NAME = 40;

/** أقل سياق يكفي وكيل برمجة: تعليمات المحرّك وأدواته لحالها تاخذ آلاف التوكنات قبل أول ملف */
export const MIN_AGENT_CONTEXT = 16_000;

/** هل يصلح النموذج وكيلاً كاملاً؟ light = للمهام الخفيفة بس؛ null = الخادم ما أعطى ما يكفي للحكم */
export function modelFit(m: Pick<ProviderModel, "context" | "tools">): "agent" | "light" | null {
  if (m.tools === false || (m.context !== undefined && m.context < MIN_AGENT_CONTEXT)) return "light";
  return m.tools && m.context ? "agent" : null;
}
