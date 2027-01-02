import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { CUT_GAVE_UP_NOTICE, CUT_RESUMED_NOTICE, INTERRUPTED_NOTICE, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { startServer, type ServerHandle } from "../src/server.js";
import { cutPrompt, MAX_CUT_RESUMES } from "../src/sessionCut.js";
import { sessionsDir, type SessionMeta } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeLater } from "./removeLater.js";

let data: string;
let project: string;
const servers: ServerHandle[] = [];
beforeEach(() => {
  data = mkdtempSync(path.join(os.tmpdir(), "seework-cut-"));
  project = mkdtempSync(path.join(os.tmpdir(), "seework-cut-p-"));
  process.env.SEEWORK_DATA_DIR = data;
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  removeLater(data);
  removeLater(project);
});

async function waitFor(cond: () => unknown) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(!!cond()).toBe(true);
}
/** أطول من مهلة الدور (300ms) */
const quiet = () => new Promise((r) => setTimeout(r, 700));

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => (adapters.push(new FakeAdapter()), adapters.at(-1)!) });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const status = (id: string) => of("session").filter((e) => e.session.id === id).at(-1)?.session.status;
  const history = async (sessionId: string) => {
    const n = of("history").length;
    send({ type: "load-history", sessionId });
    await waitFor(() => of("history").length > n);
    return of("history").at(-1)!.events;
  };
  const notices = async (id: string) => (await history(id)).flatMap((e) => (e.type === "notice" ? [e.text] : []));
  const stop = async () => {
    ws.close();
    await h.stop();
    servers.splice(servers.indexOf(h), 1);
  };
  const sent = () => adapters.flatMap((a) => a.sent);
  return { adapters, send, of, status, history, notices, stop, sent, got };
}
type Run = Awaited<ReturnType<typeof boot>>;

/** محادثة عادية، ومهمة شغّالة بمحادثتها */
async function withTask(r: Run, minutes?: number) {
  const title = "أضف زر الدفع";
  r.send({ type: "start-session", cwd: project });
  await waitFor(() => r.of("session").length);
  const chat = r.of("session")[0]!.session.id;
  r.send({ type: "add-tasks", sessionId: chat, tasks: [{ title }] });
  await waitFor(() => r.of("tasks").at(-1)?.tasks.length);
  const task = r.of("tasks").at(-1)!.tasks[0]!.id;
  if (minutes) {
    r.send({ type: "limit-task", sessionId: chat, id: task, limits: { minutes } });
    await waitFor(() => r.of("tasks").at(-1)?.tasks[0]?.limits);
  }
  r.send({ type: "start-session", cwd: project, isolation: "direct", task: { id: task } });
  await waitFor(() => r.sent().length === 1);
  const other = () => r.of("session").map((e) => e.session.id).find((x) => x !== chat);
  await waitFor(() => other() && r.status(other()!) === "running");
  const id = other()!;
  return { chat, task, id };
}
const metaFile = (id: string) => path.join(sessionsDir(), `${id}.json`);
const meta = (id: string) => JSON.parse(readFileSync(metaFile(id), "utf8")) as SessionMeta;

it("رسالة الإكمال بلغة الطلب", () => {
  expect(cutPrompt("Add a pay button")).not.toMatch(/[\u0600-\u06ff]/);
  expect(cutPrompt("أضف زر pay")).toMatch(/^أُعيد تشغيل/);
  expect(cutPrompt("")).not.toContain("آخر طلب من المستخدم");
});

describe("المهمة المقطوعة تكمل بعد إعادة التشغيل", () => {
  it("تكمل في محادثتها بآخر طلب، والمحادثة العادية تبقى منقطعة", async () => {
    const a = await boot();
    const { id, chat } = await withTask(a);
    a.send({ type: "prompt", sessionId: chat, text: "اشرح المشروع" });
    await waitFor(() => a.sent().length === 2);
    await a.stop();

    const b = await boot();
    await waitFor(() => b.sent().length);
    await quiet();
    expect(b.sent()).toHaveLength(1);
    expect(b.sent()[0]).toContain("أضف زر الدفع");
    expect(b.status(id)).toBe("running");
    expect(b.status(chat)).toBe("idle");
    expect(await b.notices(id)).toEqual([INTERRUPTED_NOTICE, CUT_RESUMED_NOTICE]);
    expect(await b.notices(chat)).toEqual([INTERRUPTED_NOTICE]);
    // رسالة الإكمال ما تبان كأن المستخدم كتبها
    expect((await b.history(id)).filter((e) => e.type === "user-text")).toHaveLength(1);

    const eng = b.adapters.find((x) => x.sent.length)!;
    eng.host.onText("تم.");
    eng.host.onTurnDone({ usage: { costUsd: 0 }, isError: false });
    await waitFor(() => b.status(id) === "idle");
    await b.stop();
    // خلصت: ما ترجع تشتغل
    const c = await boot();
    await quiet();
    expect(c.sent()).toEqual([]);
  });

  it("كانت تنتظر موافقتك: تكمل وتطلبها من جديد", async () => {
    const a = await boot();
    const { id } = await withTask(a);
    void a.adapters.find((x) => x.sent.length)!.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "ls" }, signal: new AbortController().signal });
    await waitFor(() => a.status(id) === "awaiting-approval");
    await a.stop();
    const b = await boot();
    await waitFor(() => b.sent().length === 1);
    expect((await b.history(id)).some((e) => e.type === "approval-resolved" && e.restart)).toBe(true);
  });

  it("أوقفها المستخدم، أو علّمها «تمت»: ما تكمل", async () => {
    const a = await boot();
    const { id, task, chat } = await withTask(a);
    a.send({ type: "interrupt", sessionId: id });
    await waitFor(() => meta(id).halted);
    await a.stop();
    const b = await boot();
    await quiet();
    expect(b.sent()).toEqual([]);

    b.send({ type: "prompt", sessionId: id, text: "كمّل" });
    await waitFor(() => b.sent().length === 1);
    expect(meta(id).halted).toBeUndefined();
    b.send({ type: "update-task", sessionId: chat, id: task, done: true });
    await waitFor(() => b.of("tasks").at(-1)?.tasks[0]?.doneAt);
    await b.stop();
    const c = await boot();
    await quiet();
    expect(c.sent()).toEqual([]);
  });

  it("تكرر الانقطاع: تقف وتقول للمستخدم، ورسالة منه تبدأ العدّ من جديد", async () => {
    let r = await boot();
    const { id } = await withTask(r);
    for (let i = 0; i < MAX_CUT_RESUMES; i++) {
      await r.stop();
      r = await boot();
      await waitFor(() => r.sent().length === 1);
    }
    await r.stop();
    r = await boot();
    await quiet();
    expect(r.sent()).toEqual([]);
    expect(await r.notices(id)).toContain(CUT_GAVE_UP_NOTICE);
    r.send({ type: "prompt", sessionId: id, text: "كمّل" });
    await waitFor(() => r.sent().length === 1);
    await r.stop();
    r = await boot();
    await waitFor(() => r.sent().length === 1);
  });

  it("انقفل قبل أول رسالة: ترسلها كما هي", async () => {
    const a = await boot();
    const { id } = await withTask(a);
    await a.stop();
    writeFileSync(path.join(sessionsDir(), `${id}.jsonl`), "");
    writeFileSync(metaFile(id), JSON.stringify({ ...meta(id), status: "idle", cut: { kind: "first", text: "نص المهمة الأول" } }));
    const b = await boot();
    await waitFor(() => b.sent().length === 1);
    expect(b.sent()).toEqual(["نص المهمة الأول"]);
    expect((await b.history(id)).map((e) => e.type)).toContain("user-text");
  });

  it("عدّ السقف يكمل من قبل الانقطاع، ولو خلص الوقت توقف", async () => {
    const a = await boot();
    const { id } = await withTask(a, 2);
    await a.stop();
    const saved = meta(id);
    expect(saved.run).toMatchObject({ cost: 0, since: expect.any(Number) });
    const spent = (ms: number) => writeFileSync(metaFile(id), JSON.stringify({ ...saved, run: { cost: 0.5, ms, since: saved.lastActivity - 30_000 } }));
    spent(60_000);
    const b = await boot();
    await waitFor(() => b.sent().length === 1);
    const { run } = meta(id);
    expect(run!.cost).toBe(0.5);
    expect(run!.ms).toBeGreaterThanOrEqual(90_000);
    expect(run!.ms).toBeLessThan(95_000);
    await b.stop();
    spent(100_000);
    const c = await boot();
    await waitFor(() => c.of("notice").some((e) => e.text.includes("حد الوقت")));
    await waitFor(() => meta(id).halted);
  });
});
