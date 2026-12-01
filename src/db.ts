import Database from "better-sqlite3";
import { phoneKey } from "./phone.js";

export interface Contact {
  id: number;
  name: string;
  phone: string;
  jid: string;
  notes: string | null;
}

export type MessageSource = "chat" | "owner" | "send" | "job" | "relay";

export interface StoredMessage {
  id: number;
  jid: string;
  role: "user" | "assistant";
  text: string;
  source: MessageSource;
  createdAt: string;
}

export interface Report {
  id: number;
  jid: string;
  messages: string[];
  createdAt: string;
}

export interface Job {
  id: number;
  cron: string | null;
  runAt: string | null;
  nextRunAt: string | null;
  targetJid: string;
  kind: "texto" | "agente";
  content: string;
  active: boolean;
}

export type NewJob = Omit<Job, "id" | "active">;

export interface OutboxItem {
  id: number;
  jid: string;
  text: string;
}

export type Db = ReturnType<typeof openDb>;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    phone_key TEXT NOT NULL UNIQUE,
    jid TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jid TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_jid ON messages(jid, id);
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jid TEXT NOT NULL,
    messages TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cron TEXT,
    run_at TEXT,
    next_run_at TEXT,
    target_jid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('texto','agente')),
    content TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok','error','skipped')),
    detail TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jid TEXT NOT NULL,
    text TEXT NOT NULL,
    sent_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_usage (
    day TEXT PRIMARY KEY,
    calls INTEGER NOT NULL DEFAULT 0,
    notified INTEGER NOT NULL DEFAULT 0
  );
`;

const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

const nowIso = () => new Date().toISOString();

type JobRow = {
  id: number; cron: string | null; run_at: string | null; next_run_at: string | null;
  target_jid: string; kind: "texto" | "agente"; content: string; active: number;
};
const toJob = (r: JobRow): Job => ({
  id: r.id, cron: r.cron, runAt: r.run_at, nextRunAt: r.next_run_at,
  targetJid: r.target_jid, kind: r.kind, content: r.content, active: r.active === 1,
});

export function openDb(path: string) {
  const sql = new Database(path);
  sql.pragma("journal_mode = WAL");
  sql.exec(SCHEMA);

  const contacts = {
    add(c: { name: string; phone: string; jid: string; notes?: string }): Contact {
      const info = sql
        .prepare("INSERT INTO contacts (name, phone, phone_key, jid, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(c.name.trim(), c.phone, phoneKey(c.phone), c.jid, c.notes ?? null, nowIso());
      return { id: Number(info.lastInsertRowid), name: c.name.trim(), phone: c.phone, jid: c.jid, notes: c.notes ?? null };
    },
    list(): Contact[] {
      return sql.prepare("SELECT id, name, phone, jid, notes FROM contacts ORDER BY name").all() as Contact[];
    },
    findByName(q: string): Contact[] {
      const needle = fold(q);
      if (!needle) return [];
      const all = contacts.list();
      const exact = all.filter((c) => fold(c.name) === needle);
      if (exact.length) return exact;
      return all.filter((c) => fold(c.name).startsWith(needle));
    },
    findByPhone(phone: string): Contact | undefined {
      return sql
        .prepare("SELECT id, name, phone, jid, notes FROM contacts WHERE phone_key = ?")
        .get(phoneKey(phone)) as Contact | undefined;
    },
    findByJid(jid: string): Contact | undefined {
      return sql.prepare("SELECT id, name, phone, jid, notes FROM contacts WHERE jid = ?").get(jid) as
        | Contact
        | undefined;
    },
  };

  const messages = {
    add(m: { jid: string; role: "user" | "assistant"; text: string; source: MessageSource }): void {
      sql
        .prepare("INSERT INTO messages (jid, role, text, source, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(m.jid, m.role, m.text, m.source, nowIso());
    },
    recent(jid: string, limit: number): StoredMessage[] {
      const rows = sql
        .prepare(
          "SELECT id, jid, role, text, source, created_at AS createdAt FROM messages WHERE jid = ? ORDER BY id DESC LIMIT ?",
        )
        .all(jid, limit) as StoredMessage[];
      return rows.reverse();
    },
  };

  const reports = {
    add(jid: string, msgs: string[], at: Date = new Date()): number {
      const info = sql
        .prepare("INSERT INTO reports (jid, messages, created_at) VALUES (?, ?, ?)")
        .run(jid, JSON.stringify(msgs), at.toISOString());
      return Number(info.lastInsertRowid);
    },
    since(jid: string, sinceIso: string): Report[] {
      const rows = sql
        .prepare("SELECT id, jid, messages, created_at FROM reports WHERE jid = ? AND created_at >= ? ORDER BY id")
        .all(jid, sinceIso) as { id: number; jid: string; messages: string; created_at: string }[];
      return rows.map((r) => ({ id: r.id, jid: r.jid, messages: JSON.parse(r.messages), createdAt: r.created_at }));
    },
  };

  const jobs = {
    add(j: NewJob): Job {
      const info = sql
        .prepare(
          "INSERT INTO jobs (cron, run_at, next_run_at, target_jid, kind, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(j.cron, j.runAt, j.nextRunAt, j.targetJid, j.kind, j.content, nowIso());
      return { ...j, id: Number(info.lastInsertRowid), active: true };
    },
    due(now: string): Job[] {
      return (
        sql.prepare("SELECT * FROM jobs WHERE active = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY id").all(now) as JobRow[]
      ).map(toJob);
    },
    setNextRun(id: number, next: string | null): void {
      if (next === null) sql.prepare("UPDATE jobs SET next_run_at = NULL, active = 0 WHERE id = ?").run(id);
      else sql.prepare("UPDATE jobs SET next_run_at = ? WHERE id = ?").run(next, id);
    },
    listActive(): Job[] {
      return (sql.prepare("SELECT * FROM jobs WHERE active = 1 ORDER BY id").all() as JobRow[]).map(toJob);
    },
    cancel(id: number): boolean {
      return sql.prepare("UPDATE jobs SET active = 0 WHERE id = ? AND active = 1").run(id).changes > 0;
    },
  };

  const jobRuns = {
    add(jobId: number, status: "ok" | "error" | "skipped", detail?: string): void {
      sql
        .prepare("INSERT INTO job_runs (job_id, status, detail, created_at) VALUES (?, ?, ?, ?)")
        .run(jobId, status, detail ?? null, nowIso());
    },
    list(jobId: number): { status: string; detail: string | null }[] {
      return sql.prepare("SELECT status, detail FROM job_runs WHERE job_id = ? ORDER BY id").all(jobId) as {
        status: string;
        detail: string | null;
      }[];
    },
  };

  const outbox = {
    enqueue(jid: string, text: string): number {
      const info = sql.prepare("INSERT INTO outbox (jid, text, created_at) VALUES (?, ?, ?)").run(jid, text, nowIso());
      return Number(info.lastInsertRowid);
    },
    pending(): OutboxItem[] {
      return sql.prepare("SELECT id, jid, text FROM outbox WHERE sent_at IS NULL ORDER BY id").all() as OutboxItem[];
    },
    markSent(id: number): void {
      sql.prepare("UPDATE outbox SET sent_at = ? WHERE id = ?").run(nowIso(), id);
    },
  };

  /** Calls made to the AI provider per day, for the daily cap. */
  const aiUsage = {
    get(day: string): { calls: number; notified: boolean } {
      const row = sql.prepare("SELECT calls, notified FROM ai_usage WHERE day = ?").get(day) as
        | { calls: number; notified: number }
        | undefined;
      return { calls: row?.calls ?? 0, notified: !!row?.notified };
    },
    increment(day: string): number {
      sql
        .prepare("INSERT INTO ai_usage (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = calls + 1")
        .run(day);
      return aiUsage.get(day).calls;
    },
    markNotified(day: string): void {
      sql
        .prepare("INSERT INTO ai_usage (day, notified) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET notified = 1")
        .run(day);
    },
  };

  return { contacts, messages, reports, jobs, jobRuns, outbox, aiUsage, close: () => sql.close() };
}
