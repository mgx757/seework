import { useEffect, useId, useState } from "react";
import { ANY_FREE_MODEL, MAX_FALLBACK_USD, type ClientCommand, type FallbackState, type ModelProvider, type ProviderQuota } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
const k = (n: number) => (n >= 1000 ? tx(`${Math.round(n / 1000)} ألف`, `${Math.round(n / 1000)}K`) : String(n));

/** المتبقي كما أعلنه المزوّد؛ فاضي = ما أعلن شي */
export function quotaLines(p: Pick<ModelProvider, "id" | "quota">): string[] {
  const q: ProviderQuota | undefined = p.quota;
  if (!q) return [];
  const { requests, tokens, keyUsd, todayUsd } = q;
  const each = { daily: tx("يتجدد كل يوم", "resets daily"), weekly: tx("يتجدد كل أسبوع", "resets weekly"), monthly: tx("يتجدد كل شهر", "resets monthly") };
  return [
    ...(requests ? [p.id === "openrouter"
      ? tx(`طلبات النماذج المجانية اليوم: بقي ${requests.left} من ${requests.limit}`, `Free model requests today: ${requests.left} of ${requests.limit} left`)
      : tx(`طلبات اليوم: بقي ${requests.left} من ${requests.limit}`, `Requests today: ${requests.left} of ${requests.limit} left`)] : []),
    ...(tokens ? [tx(`توكن في الدقيقة: بقي ${k(tokens.left)} من ${k(tokens.limit)}`, `Tokens per minute: ${k(tokens.left)} of ${k(tokens.limit)} left`)] : []),
    ...(keyUsd ? [tx(`حد المفتاح: بقي ${usd(keyUsd.left)} من ${usd(keyUsd.limit)}`, `Key limit: ${usd(keyUsd.left)} of ${usd(keyUsd.limit)} left`) + (keyUsd.reset ? ` · ${each[keyUsd.reset]}` : "")] : []),
    ...(todayUsd ? [tx(`صُرف اليوم بهذا المفتاح: ${usd(todayUsd)}`, `Spent today with this key: ${usd(todayUsd)}`)] : []),
  ];
}

interface Option { id: string; name: string; free: boolean }
/** اللي يصلح بديلاً: يستخدم الأدوات، ومجاني أو محلي، أو من OpenRouter (يعلن تكلفة كل رد فينطبق السقف) */
export function fallbackOptions(providers: readonly ModelProvider[]): Option[] {
  const local = (p: ModelProvider) => p.kind === "local" || (p.kind === "custom" && /^https?:\/\/(localhost|127\.|\[::1\])/i.test(p.baseUrl ?? ""));
  return providers.flatMap((p) => p.models.filter((m) => m.tools !== false && (local(p) || m.free || p.id === "openrouter")).map((m) => ({ id: `${p.id}/${m.id}`, name: `${p.name} / ${m.name}`, free: local(p) || !!m.free })))
    .sort((a, b) => Number(b.free) - Number(a.free));
}

type Mode = "" | typeof ANY_FREE_MODEL | "one";
const modeOf = (model: string): Mode => (model === "" || model === ANY_FREE_MODEL ? model : "one");

/** وش يصير لما يتعذّر النموذج المختار وسط الشغل */
export function FallbackModel(props: { state: FallbackState; providers: readonly ModelProvider[]; connected: boolean; savedAt?: number | undefined; save: (cmd: ClientCommand) => void }) {
  const { state } = props;
  const [mode, setMode] = useState<Mode>(modeOf(state.model));
  const [model, setModel] = useState(modeOf(state.model) === "one" ? state.model : "");
  const [cap, setCap] = useState(state.dailyUsd ? String(state.dailyUsd) : "");
  const list = useId();
  useEffect(() => {
    setMode(modeOf(state.model));
    setModel(modeOf(state.model) === "one" ? state.model : "");
    setCap(state.dailyUsd ? String(state.dailyUsd) : "");
  }, [state.model, state.dailyUsd, props.savedAt]);

  const options = fallbackOptions(props.providers);
  const chosen = options.find((o) => o.id === model.trim());
  const paid = mode === "one" && !!chosen && !chosen.free;
  const amount = Number(cap.replace(",", "."));
  const next = mode === "one" ? model.trim() : mode;
  const ready = mode !== "one" || (!!chosen && (!paid || (amount >= 0.01 && amount <= MAX_FALLBACK_USD)));
  const dirty = next !== state.model || (paid && amount !== state.dailyUsd);
  const choices: [Mode, string, string][] = [
    ["", tx("بدون بديل", "No fallback"), tx("يتوقف الوكيل ويعرض السبب.", "The agent stops and shows the reason.")],
    [ANY_FREE_MODEL, tx("أي نموذج مجاني أو على جهازك", "Any free or local model"), tx("بلا تكلفة أبداً.", "Never costs anything.")],
    ["one", tx("نموذج أحدده", "A model I choose"), tx("مجاني، أو مدفوع بسقف يومي.", "Free, or paid with a daily cap.")],
  ];

  return (
    <form className="box fallback" onSubmit={(e) => {
      e.preventDefault();
      if (ready && dirty) props.save({ type: "fallback-save", model: next, ...(paid ? { dailyUsd: amount } : {}) });
    }}>
      <fieldset>
        <legend>{tx("إذا تعذّر النموذج المختار", "If the chosen model is not available")}</legend>
        <p className="muted small-text">{tx("في محرّك HUOM: إذا كان النموذج مشغولاً أو انتهت حصته أو رصيده، يكمل الوكيل الرد نفسه بالبديل. ورسالتك التالية تعود إلى نموذجك.", "With the HUOM engine: if the model is busy, or its quota or credit runs out, the agent finishes the same reply with the fallback. Your next message goes back to your model.")}</p>
        {choices.map(([value, label, hint]) => (
          <label key={value} className="row fallback-choice">
            <input type="radio" name={`${list}-mode`} checked={mode === value} onChange={() => setMode(value)} />
            <span>{label} <span className="muted small-text">{hint}</span></span>
          </label>
        ))}
      </fieldset>
      {mode === "one" && (
        <div className="row key-row">
          <input className="input mono grow" dir="ltr" spellCheck={false} list={list} value={model} onChange={(e) => setModel(e.target.value)} aria-label={tx("النموذج البديل", "Fallback model")} placeholder={tx("اكتب اسم النموذج واختره", "Type a model name and pick it")} />
          <datalist id={list}>{options.map((o) => <option key={o.id} value={o.id}>{o.free ? `${o.name} · ${tx("بلا تكلفة", "no cost")}` : o.name}</option>)}</datalist>
          {paid && (
            <label className="row fallback-cap">
              <span className="small-text">{tx("السقف اليومي بالدولار", "Daily cap in USD")}</span>
              <input className="input" dir="ltr" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="1.00" />
            </label>
          )}
        </div>
      )}
      {mode === "one" && model.trim() && !chosen && <p className="muted small-text">{tx("اختر نموذجاً من القائمة. تظهر فيها النماذج المتاحة الآن فقط.", "Pick a model from the list. It shows only the models available now.")}</p>}
      {paid && <p className="muted small-text">{tx("هذا النموذج مدفوع. يتوقف البديل عند السقف، وقد يتجاوزه آخر رد قليلاً.", "This model costs money. The fallback stops at the cap; the last reply can go slightly over it.")}</p>}
      {(state.dailyUsd !== undefined || state.spentUsd > 0) && <p className="small-text">{tx(`صُرف على البديل اليوم: ${usd(state.spentUsd)}`, `Spent on the fallback today: ${usd(state.spentUsd)}`)}{state.dailyUsd !== undefined && tx(` من ${usd(state.dailyUsd)}`, ` of ${usd(state.dailyUsd)}`)}</p>}
      {dirty && <div className="modal-actions"><button type="submit" className="btn small primary" disabled={!props.connected || !ready}>{tx("حفظ البديل", "Save fallback")}</button></div>}
    </form>
  );
}
