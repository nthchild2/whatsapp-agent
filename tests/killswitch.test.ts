import { describe, it, expect, beforeEach } from "vitest";
import type { ChatCompletionMessage } from "openai/resources/chat/completions.js";
import { AiPausedError, DAILY_LIMIT_REPLY, createAiGuard } from "../src/agent/guard.js";
import { createChat, type ChatFn } from "../src/agent/llm.js";
import { runAgent, SATURATED_REPLY } from "../src/agent/loop.js";
import type { ToolContext } from "../src/agent/tools/types.js";
import { loadConfig } from "../src/config.js";
import { openDb, type Db } from "../src/db.js";
import { Outbox } from "../src/outbox.js";
import { createScheduler } from "../src/scheduler.js";

const OWNER = "5215500000000@s.whatsapp.net";
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };

let db: Db;
let clock: Date;
let notified: number[];
const now = () => clock;
const guard = (dailyLimit: number, cooldownMs = 5 * 60_000) =>
  createAiGuard({ db, dailyLimit, cooldownMs, now, onLimitReached: (limit) => notified.push(limit) });

const reason = (fn: () => void): string | undefined => {
  try {
    fn();
  } catch (err) {
    if (err instanceof AiPausedError) return err.reason;
    throw err;
  }
  return undefined;
};

beforeEach(() => {
  db = openDb(":memory:");
  clock = new Date("2026-11-30T18:00:00Z"); // 12:00 CDMX
  notified = [];
});

describe("daily cap", () => {
  it("lets calls through up to the limit and blocks the next one", () => {
    const g = guard(3);
    g.before();
    g.before();
    g.before();
    expect(reason(() => g.before())).toBe("daily_limit");
    expect(db.aiUsage.get("2026-11-30").calls).toBe(3);
  });

  it("tells the owner once when the limit is reached, not on every blocked call", () => {
    const g = guard(2);
    g.before();
    expect(notified).toEqual([]);
    g.before();
    expect(notified).toEqual([2]);
    reason(() => g.before());
    reason(() => g.before());
    expect(notified).toEqual([2]);
  });

  it("keeps the count and the notice across a restart", () => {
    const first = guard(2);
    first.before();
    first.before();
    const afterRestart = guard(2);
    expect(reason(() => afterRestart.before())).toBe("daily_limit");
    expect(notified).toEqual([2]);
  });

  it("starts a fresh count at midnight in Mexico City", () => {
    const g = guard(1);
    clock = new Date("2026-12-01T05:59:00Z"); // 23:59 CDMX, still Nov 30
    g.before();
    expect(reason(() => g.before())).toBe("daily_limit");
    clock = new Date("2026-12-01T06:01:00Z"); // 00:01 CDMX, Dec 1
    expect(reason(() => g.before())).toBeUndefined();
    expect(db.aiUsage.get("2026-12-01").calls).toBe(1);
  });

  it("has no cap when the limit is 0", () => {
    const g = guard(0);
    for (let i = 0; i < 50; i++) g.before();
    expect(db.aiUsage.get("2026-11-30").calls).toBe(50);
    expect(notified).toEqual([]);
  });
});

describe("cooldown after the provider rejects", () => {
  it("blocks calls without counting them until the cooldown passes", () => {
    const g = guard(100, 5 * 60_000);
    g.before();
    g.rateLimited();
    clock = new Date(clock.getTime() + 4 * 60_000);
    expect(reason(() => g.before())).toBe("cooldown");
    expect(db.aiUsage.get("2026-11-30").calls).toBe(1);
    clock = new Date(clock.getTime() + 2 * 60_000);
    expect(reason(() => g.before())).toBeUndefined();
  });
});

describe("createChat with a guard", () => {
  const ok = { role: "assistant", content: "hola", refusal: null } as ChatCompletionMessage;
  const cfg = { baseUrl: "x", apiKey: "k", model: "m" };

  it("does not call the provider when the guard blocks", async () => {
    let providerCalls = 0;
    const client = {
      chat: {
        completions: {
          create: async () => {
            providerCalls++;
            return { choices: [{ message: ok }] };
          },
        },
      },
    };
    const g = guard(1);
    const chat = createChat(cfg, { client, sleep: async () => {}, guard: g });
    await chat([], []);
    await expect(chat([], [])).rejects.toBeInstanceOf(AiPausedError);
    expect(providerCalls).toBe(1);
  });

  it("counts every attempt and starts the cooldown when the 429s don't stop", async () => {
    const client = {
      chat: { completions: { create: async () => Promise.reject(Object.assign(new Error("429"), { status: 429 })) } },
    };
    const g = guard(100);
    const chat = createChat(cfg, { client, sleep: async () => {}, guard: g });
    await expect(chat([], [])).rejects.toThrow("429");
    expect(db.aiUsage.get("2026-11-30").calls).toBe(3);
    expect(reason(() => g.before())).toBe("cooldown");
  });
});

describe("what people see when the AI is paused", () => {
  const paused = (r: "daily_limit" | "cooldown"): ChatFn => async () => {
    throw new AiPausedError(r);
  };
  const run = (chat: ChatFn) => runAgent({ chat, system: "s", history: [], tools: [], ctx: {} as ToolContext });

  it("answers the fixed daily-limit message", async () => {
    expect(await run(paused("daily_limit"))).toBe(DAILY_LIMIT_REPLY);
  });

  it("answers the usual saturated message during a cooldown", async () => {
    expect(await run(paused("cooldown"))).toBe(SATURATED_REPLY);
  });

  it("does not send the daily-limit message as a scheduled job; it reports the failure to the owner", async () => {
    db.contacts.add(MAXI);
    const outbox = new Outbox(db, { sendText: () => Promise.reject(new Error("offline")), setTyping: async () => {} }, {
      sleep: async () => {},
    });
    const scheduler = createScheduler({
      db,
      outbox,
      chat: paused("daily_limit"),
      ownerJid: OWNER,
      historyLimit: 40,
      channel: { resolveJid: async () => null },
    });
    const job = db.jobs.add({
      cron: "0 14 * * *",
      runAt: null,
      nextRunAt: "2026-11-30T20:00:00.000Z",
      targetJid: MAXI.jid,
      kind: "agente",
      content: "Saluda a Maxi",
    });
    await scheduler.tick(new Date("2026-11-30T20:01:00Z"));
    const queued = db.outbox.pending();
    expect(queued.map((i) => i.jid)).toEqual([OWNER]);
    expect(queued[0].text).toMatch(/tope diario/);
    expect(db.jobRuns.list(job.id)[0].status).toBe("error");
  });
});

describe("AI_DAILY_LIMIT", () => {
  const base = { OWNER_PHONE: "+5215512345678", SEND_TOKEN: "x".repeat(32), AI_API_KEY: "k", AI_MODEL: "m" };

  it("defaults to 200 calls a day", () => {
    expect(loadConfig(base).aiDailyLimit).toBe(200);
  });

  it("reads an override, and 0 turns the cap off", () => {
    expect(loadConfig({ ...base, AI_DAILY_LIMIT: "50" }).aiDailyLimit).toBe(50);
    expect(loadConfig({ ...base, AI_DAILY_LIMIT: "0" }).aiDailyLimit).toBe(0);
  });

  it("rejects a value that is not a whole number", () => {
    expect(() => loadConfig({ ...base, AI_DAILY_LIMIT: "muchas" })).toThrow(/AI_DAILY_LIMIT/);
    expect(() => loadConfig({ ...base, AI_DAILY_LIMIT: "-5" })).toThrow(/AI_DAILY_LIMIT/);
  });
});
