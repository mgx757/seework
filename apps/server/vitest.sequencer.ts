import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * وقت كل ملف بالثواني على أجهزة GitHub (ويندوز)، للملفات الأطول من الوسط. تقسيم vitest الافتراضي يعدّ الملفات بس، فيطلع
 * جزء يشتغل ضعف غيره وكل الفحوص تنتظره. الأرقام تقريبية: ملف جديد أو تغيّر وقته ما يضر، بس التوازن يخف.
 * تحديثها: أوقات الملفات مطبوعة في سجل «Build, test server part».
 */
const SECONDS: Record<string, number> = {
  "agent-preview-steps": 66, "task-chain": 64, "claude-trust": 56, packages: 53, workspace: 48, "workspace-extras": 40,
  opencode: 38, "workspace-update": 34, "merge-guard": 34, "agent-browser": 29, unmerged: 29, "page-tests": 26, acp: 21,
  schedules: 19, automations: 18, "session-move": 17, "auto-fix": 17, "session-commands": 16, "secret-scan": 15,
  terminal: 15, "seework-tools": 14, safety: 13, "browser-visual": 13, pr: 12, "git-hostile-config": 12, codex: 11,
  "browser-compare": 11, "task-queue": 11, "merge-notes": 11, "agent-preview": 10, headless: 10, "procs-orphans": 10,
  "claude-sensitive-read": 10, "huom-coding": 9, "engine-stats": 9, "session-browser": 9, "project-links": 9, judge: 9,
  "claude-delegate": 9, "git-view": 8, team: 7, "seework-code-tools": 6, "vuln-scan": 6, "network-resume": 6,
};
const DEFAULT_SECONDS = 3;

const name = (s: TestSpecification) => s.moduleId.replace(/^.*[\\/]|\.test\.ts$/g, "");
const seconds = (s: TestSpecification) => SECONDS[name(s)] ?? DEFAULT_SECONDS;
const order = (a: TestSpecification, b: TestSpecification) => seconds(b) - seconds(a) || (name(a) < name(b) ? -1 : 1);

/** كم واحد من ملفات المجموعة يشتغل مع بعض: المتسلسلة وحدة وحدة، فثانيتها أغلى */
const WORKERS: Record<string, number> = { parallel: 3, serial: 1 };

/** الأطول أول، وكل ملف يروح للجزء الأقل شغلاً */
export function balance<T>(files: readonly T[], cost: (f: T) => number, parts: number): T[][] {
  const out = Array.from({ length: parts }, () => ({ total: 0, files: [] as T[] }));
  for (const f of files) {
    const least = out.reduce((a, b) => (b.total < a.total ? b : a));
    least.total += cost(f);
    least.files.push(f);
  }
  return out.map((p) => p.files);
}

export class BalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return balance([...files].sort(order), (f) => seconds(f) / (WORKERS[f.project.name] ?? 1), count)[index - 1]!;
  }
  /** الطويل يبدأ أول، فما يبقى لحاله في الآخر */
  override async sort(files: TestSpecification[]) {
    return [...files].sort(order);
  }
}
