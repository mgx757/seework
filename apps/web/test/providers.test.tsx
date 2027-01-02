import { FallbackModel, fallbackOptions, quotaLines } from "../src/FallbackModel";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@seework/shared";
import { fitText, ProvidersSection, providerSummary } from "../src/Providers";

const p = (over: Partial<ModelProvider>): ModelProvider => ({ id: "x", name: "X", kind: "local", keySaved: false, state: "ok", models: [], ...over });
const m = (n: number, free = 0) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `M${i}`, ...(i < free ? { free: true as const } : {}) }));

describe("صفحة المزوّدين", () => {
  it("ملخص الحالة وعدد النماذج", () => {
    expect(providerSummary(p({ state: "off" }))).toBe("غير مشغّل");
    expect(providerSummary(p({ state: "off", kind: "cloud" }))).toBe("بدون مفتاح");
    expect(providerSummary(p({ models: m(2) }))).toBe("نموذجان");
    expect(providerSummary(p({ models: m(355, 26) }))).toBe("355 نموذجاً، منها 26 مجانية");
  });

  it("يصلح وكيلاً، أو للمهام الخفيفة بسببه", () => {
    expect(fitText({ id: "a", name: "a", tools: true, context: 32768 })).toBe("يصلح وكيلاً");
    expect(fitText({ id: "a", name: "a", tools: true, context: 4096 })).toContain("سياقه قصير");
    expect(fitText({ id: "a", name: "a", tools: false, context: 32768 })).toContain("لا يستخدم الأدوات");
    expect(fitText({ id: "a", name: "a" })).toBe("");
  });

  it("المحفوظ مفتاحه ما يعرض خانة المفتاح، والخطأ يظهر عند مزوّده", () => {
    const html = renderToStaticMarkup(<ProvidersSection connected openCode="not-installed" send={vi.fn(() => true)} state={{ at: 1, providers: [
      p({ id: "openrouter", name: "OpenRouter", kind: "cloud", keySaved: true, models: m(3) }),
      p({ id: "groq", name: "Groq", kind: "cloud", keySaved: false, state: "off" }),
      p({ id: "sw-1", name: "Mine", kind: "custom", baseUrl: "http://127.0.0.1:9/v1", state: "error", error: "تعذّر الاتصال بـ Mine." }),
    ] }} />);
    expect(html).not.toContain("مفتاح OpenRouter");
    expect(html).toContain("مفتاح Groq");
    expect(html).toContain("تعذّر الاتصال بـ Mine.");
    expect(html).toContain("إعداد OpenCode");
  });

  it("المتبقي من الحصة: اللي أعلنه المزوّد بس", () => {
    expect(quotaLines({ id: "openrouter" })).toEqual([]);
    expect(quotaLines({ id: "openrouter", quota: { at: 1, requests: { left: 12, limit: 50 }, keyUsd: { left: 3.5, limit: 5, reset: "monthly" }, todayUsd: 0 } })).toEqual([
      "طلبات النماذج المجانية اليوم: بقي 12 من 50", "حد المفتاح: بقي $3.50 من $5.00 · يتجدد كل شهر",
    ]);
    expect(quotaLines({ id: "groq", quota: { at: 1, tokens: { left: 5900, limit: 8000 } } })).toEqual(["توكن في الدقيقة: بقي 6 ألف من 8 ألف"]);
  });

  it("البديل: المدفوع من مزوّد ما يعلن التكلفة ما ينعرض، والسقف يظهر مع المدفوع", () => {
    const providers = [
      p({ id: "groq", name: "Groq", kind: "cloud", models: [{ id: "g", name: "G", tools: true }] }),
      p({ id: "openrouter", name: "OpenRouter", kind: "cloud", models: [{ id: "a/paid", name: "Paid", tools: true }, { id: "a/free", name: "Free", tools: true, free: true }, { id: "a/no", name: "No", tools: false }] }),
      p({ id: "lmstudio", name: "LM Studio", models: [{ id: "l", name: "L" }] }),
    ];
    expect(fallbackOptions(providers).map((o) => [o.id, o.free])).toEqual([["openrouter/a/free", true], ["lmstudio/l", true], ["openrouter/a/paid", false]]);
    const html = (model: string, dailyUsd?: number) => renderToStaticMarkup(<FallbackModel connected save={() => {}} providers={providers} state={{ model, spentUsd: 0.25, ...(dailyUsd ? { dailyUsd } : {}) }} />);
    expect(html("openrouter/a/paid", 1)).toContain("السقف اليومي بالدولار");
    expect(html("openrouter/a/paid", 1)).toContain("$0.25 من $1.00");
    expect(html("openrouter/a/free")).not.toContain("السقف اليومي بالدولار");
    expect(html("")).not.toContain("حفظ البديل");
  });
});
