import type { Db, MessageSource } from "./db.js";

export type SendPort = {
  sendText(jid: string, text: string): Promise<void>;
  setTyping(jid: string): Promise<void>;
};

type Opts = {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

const MIN_PAUSE_MS = 2000;
const MAX_PAUSE_MS = 5000;
const RETRY_EVERY_MS = 30_000;

/**
 * Single ordered outgoing queue, persisted in SQLite so a restart resumes
 * where it left off. Pauses 2–5 s with "typing…" before every message.
 */
export class Outbox {
  private running: Promise<void> | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(
    private readonly db: Db,
    private readonly port: SendPort,
    opts: Opts = {},
  ) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
  }

  send(jid: string, text: string, source: MessageSource): void {
    this.db.outbox.enqueue(jid, text);
    this.db.messages.add({ jid, role: "assistant", text, source });
    void this.drain();
  }

  drain(): Promise<void> {
    if (!this.running) {
      this.running = this.loop().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  start(): void {
    void this.drain();
    setInterval(() => void this.drain(), RETRY_EVERY_MS).unref();
  }

  private async loop(): Promise<void> {
    for (;;) {
      const item = this.db.outbox.pending()[0];
      if (!item) return;
      try {
        await this.port.setTyping(item.jid);
        await this.sleep(MIN_PAUSE_MS + this.random() * (MAX_PAUSE_MS - MIN_PAUSE_MS));
        await this.port.sendText(item.jid, item.text);
        this.db.outbox.markSent(item.id);
      } catch (err) {
        console.error(`[outbox] no se pudo enviar #${item.id}, se reintentará:`, (err as Error).message);
        return;
      }
    }
  }
}
