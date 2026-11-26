import { describe, it, expect, beforeEach } from "vitest";
import type { ChatCompletionMessage, ChatCompletionTool } from "openai/resources/chat/completions.js";
import { openDb, type Db, type NewJob } from "../src/db.js";
import { Outbox } from "../src/outbox.js";
import { createScheduler } from "../src/scheduler.js";
import type { ChatFn } from "../src/agent/llm.js";

const OWNER = "5215500000000@s.whatsapp.net";
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };
const NOW = new Date("2026-11-26T20:01:00Z"); // 14:01 CDMX

let db: Db;
let toolsSeen: ChatCompletionTool[][];
let chatReply: () => Promise<ChatCompletionMessage>;
let scheduler: ReturnType<typeof createScheduler>;
const queued = () => db.outbox.pending().map((i) => ({ jid: i.jid, text: i.text }));

const chat: ChatFn = async (_messages, tools) => {
  toolsSeen.push(tools);
  return chatReply();
};

const daily = (over: Partial<NewJob> = {}): NewJob => ({
  cron: "0 14 * * *",
  runAt: null,
  nextRunAt: "2026-11-26T20:00:00.000Z",
  targetJid: MAXI.jid,
  kind: "texto",
  content: "¿Ya viste los deptos?",
  ...over,
});

beforeEach(() => {
  db = openDb(":memory:");
  db.contacts.add(MAXI);
  toolsSeen = [];
  chatReply = async () => ({ role: "assistant", content: "Hola Maxi, hoy hay 3 nuevos", refusal: null }) as ChatCompletionMessage;
  const outbox = new Outbox(db, { sendText: () => Promise.reject(new Error("offline")), setTyping: async () => {} }, {
    sleep: async () => {},
  });
  scheduler = createScheduler({ db, outbox, chat, ownerJid: OWNER, historyLimit: 40, channel: { resolveJid: async () => null } });
});

describe("scheduler.tick", () => {
  it("sends a due text job and schedules tomorrow", async () => {
    const j = db.jobs.add(daily());
    await scheduler.tick(NOW);
    expect(queued()).toEqual([{ jid: MAXI.jid, text: "¿Ya viste los deptos?" }]);
    expect(db.jobRuns.list(j.id)).toEqual([{ status: "ok", detail: null }]);
    expect(db.jobs.listActive()[0].nextRunAt).toBe("2026-11-27T20:00:00.000Z");
  });

  it("skips a job missed by more than an hour but keeps the schedule", async () => {
    const j = db.jobs.add(daily());
    await scheduler.tick(new Date("2026-11-26T22:30:00Z"));
    expect(queued()).toEqual([]);
    expect(db.jobRuns.list(j.id)[0].status).toBe("skipped");
    expect(db.jobs.listActive()[0].nextRunAt).toBe("2026-11-27T20:00:00.000Z");
  });

  it("deactivates a one-off job after it runs", async () => {
    db.jobs.add(daily({ cron: null, runAt: "2026-11-26T20:00:00.000Z" }));
    await scheduler.tick(NOW);
    expect(queued()).toHaveLength(1);
    expect(db.jobs.listActive()).toEqual([]);
  });

  it("runs agent jobs with no tools and sends the result to the target", async () => {
    db.jobs.add(daily({ kind: "agente", content: "Pregúntale a Maxi si vio los deptos" }));
    await scheduler.tick(NOW);
    expect(toolsSeen).toEqual([[]]);
    expect(queued()).toEqual([{ jid: MAXI.jid, text: "Hola Maxi, hoy hay 3 nuevos" }]);
  });

  it("on model failure sends nothing to the target and tells the owner", async () => {
    chatReply = () => Promise.reject(Object.assign(new Error("quota"), { status: 429 }));
    const j = db.jobs.add(daily({ kind: "agente", content: "x" }));
    await scheduler.tick(NOW);
    expect(queued()).toEqual([{ jid: OWNER, text: expect.stringMatching(/^Falló la tarea #1/) }]);
    expect(db.jobRuns.list(j.id)[0].status).toBe("error");
    expect(db.jobs.listActive()[0].nextRunAt).toBe("2026-11-27T20:00:00.000Z");
  });

  it("does nothing for jobs that are not due", async () => {
    db.jobs.add(daily({ nextRunAt: "2026-11-27T20:00:00.000Z" }));
    await scheduler.tick(NOW);
    expect(queued()).toEqual([]);
  });
});
