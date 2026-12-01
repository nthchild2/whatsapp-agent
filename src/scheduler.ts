import type { Channel } from "./channel/types.js";
import type { Db, Job } from "./db.js";
import type { Outbox } from "./outbox.js";
import type { ChatFn } from "./agent/llm.js";
import { DAILY_LIMIT_REPLY } from "./agent/guard.js";
import { SATURATED_REPLY, runAgent } from "./agent/loop.js";
import { computeNextRun } from "./agent/tools/admin.js";
import { OWNER_SYSTEM, buildContactSystem, withNow } from "./agent/prompts.js";
import { historyFor, reportsFor } from "./router.js";

const MAX_LATE_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;

export type SchedulerDeps = {
  db: Db;
  outbox: Outbox;
  chat: ChatFn;
  ownerJid: string;
  historyLimit: number;
  channel: Pick<Channel, "resolveJid">;
};

export function createScheduler(deps: SchedulerDeps) {
  const { db, outbox } = deps;

  async function runAgentJob(job: Job, now: Date): Promise<string> {
    const isOwner = job.targetJid === deps.ownerJid;
    const contact = isOwner ? undefined : db.contacts.findByJid(job.targetJid);
    if (!isOwner && !contact) throw new Error("el destinatario ya no está en contactos");
    const base = isOwner ? OWNER_SYSTEM : buildContactSystem(contact!, reportsFor(db, job.targetJid, now));
    const name = isOwner ? "el dueño" : contact!.name;
    const reply = await runAgent({
      chat: deps.chat,
      system: withNow(base, now),
      history: [
        ...historyFor(db, job.targetJid, deps.historyLimit),
        {
          role: "user",
          content: `[Tarea programada por el dueño — no es un mensaje de ${name}] ${job.content}\nEscribe solo el mensaje que se le enviará a ${name}.`,
        },
      ],
      tools: [],
      ctx: { db, outbox, channel: deps.channel, ownerJid: deps.ownerJid, senderJid: job.targetJid },
    });
    if (reply === DAILY_LIMIT_REPLY) throw new Error("se alcanzó el tope diario de la IA");
    if (reply === SATURATED_REPLY) throw new Error("el modelo no respondió");
    return reply;
  }

  async function runJob(job: Job, now: Date): Promise<void> {
    const late = now.getTime() - new Date(job.nextRunAt!).getTime();
    try {
      if (late > MAX_LATE_MS) {
        db.jobRuns.add(job.id, "skipped", `retraso de ${Math.round(late / 60000)} min`);
        console.warn(`[programador] tarea #${job.id} se saltó (retraso ${Math.round(late / 60000)} min)`);
      } else {
        const text = job.kind === "texto" ? job.content : await runAgentJob(job, now);
        outbox.send(job.targetJid, text, "job");
        db.jobRuns.add(job.id, "ok");
      }
    } catch (err) {
      const msg = (err as Error).message;
      console.error(`[programador] tarea #${job.id} falló:`, msg);
      db.jobRuns.add(job.id, "error", msg);
      outbox.send(deps.ownerJid, `Falló la tarea #${job.id}: ${msg}`, "chat");
    }
    try {
      db.jobs.setNextRun(job.id, computeNextRun(job.cron, null, now));
    } catch (err) {
      console.error(`[programador] tarea #${job.id} tiene una programación inválida; se desactiva`, err);
      db.jobs.setNextRun(job.id, null);
    }
  }

  async function tick(now: Date): Promise<void> {
    for (const job of db.jobs.due(now.toISOString())) await runJob(job, now);
  }

  let running = false;
  function start(): void {
    const safeTick = async () => {
      if (running) return;
      running = true;
      try {
        await tick(new Date());
      } finally {
        running = false;
      }
    };
    void safeTick();
    setInterval(() => void safeTick(), TICK_MS).unref();
  }

  return { tick, start };
}
