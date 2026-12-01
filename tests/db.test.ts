import { describe, it, expect, beforeEach } from "vitest";
import { openDb, type Db } from "../src/db.js";

let db: Db;
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };
const MAXIMILIANO = { name: "Maximiliano", phone: "5215522222222", jid: "5215522222222@s.whatsapp.net" };

beforeEach(() => {
  db = openDb(":memory:");
});

describe("contacts", () => {
  it("finds by name ignoring case and accents", () => {
    db.contacts.add(MAXI);
    expect(db.contacts.findByName("maxi").map((c) => c.name)).toEqual(["Maxi"]);
    expect(db.contacts.findByName("Máxi").map((c) => c.name)).toEqual(["Maxi"]);
  });

  it("returns every prefix match when the name is ambiguous", () => {
    db.contacts.add(MAXI);
    db.contacts.add(MAXIMILIANO);
    expect(db.contacts.findByName("max")).toHaveLength(2);
  });

  it("prefers an exact match over prefix matches", () => {
    db.contacts.add(MAXI);
    db.contacts.add(MAXIMILIANO);
    expect(db.contacts.findByName("maxi").map((c) => c.name)).toEqual(["Maxi"]);
  });

  it("finds by phone with or without the Mexican extra 1", () => {
    db.contacts.add(MAXI);
    expect(db.contacts.findByPhone("525511111111")?.name).toBe("Maxi");
    expect(db.contacts.findByJid(MAXI.jid)?.name).toBe("Maxi");
  });
});

describe("messages", () => {
  it("returns the latest N in chronological order", () => {
    for (const t of ["a", "b", "c"]) db.messages.add({ jid: MAXI.jid, role: "user", text: t, source: "chat" });
    expect(db.messages.recent(MAXI.jid, 2).map((m) => m.text)).toEqual(["b", "c"]);
  });
});

describe("reports", () => {
  it("excludes reports older than the cutoff", () => {
    const now = new Date("2026-11-26T20:00:00Z");
    db.reports.add(MAXI.jid, ["viejo"], new Date(now.getTime() - 8 * 86400_000));
    db.reports.add(MAXI.jid, ["nuevo"], new Date(now.getTime() - 2 * 86400_000));
    const since = new Date(now.getTime() - 7 * 86400_000).toISOString();
    expect(db.reports.since(MAXI.jid, since).map((r) => r.messages)).toEqual([["nuevo"]]);
  });
});

describe("jobs", () => {
  const base = { cron: "0 14 * * *", runAt: null, targetJid: MAXI.jid, kind: "texto" as const, content: "hola" };

  it("returns only active jobs that are due", () => {
    const due = db.jobs.add({ ...base, nextRunAt: "2026-11-26T19:00:00.000Z" });
    db.jobs.add({ ...base, nextRunAt: "2026-11-27T20:00:00.000Z" });
    const inactive = db.jobs.add({ ...base, nextRunAt: "2026-11-26T18:00:00.000Z" });
    db.jobs.cancel(inactive.id);
    expect(db.jobs.due("2026-11-26T20:00:00.000Z").map((j) => j.id)).toEqual([due.id]);
  });

  it("deactivates a job when next run is null", () => {
    const j = db.jobs.add({ ...base, nextRunAt: "2026-11-26T19:00:00.000Z" });
    db.jobs.setNextRun(j.id, null);
    expect(db.jobs.listActive()).toHaveLength(0);
  });
});

describe("outbox", () => {
  it("excludes sent items from pending", () => {
    const a = db.outbox.enqueue(MAXI.jid, "uno");
    db.outbox.enqueue(MAXI.jid, "dos");
    db.outbox.markSent(a);
    expect(db.outbox.pending().map((i) => i.text)).toEqual(["dos"]);
  });
});
