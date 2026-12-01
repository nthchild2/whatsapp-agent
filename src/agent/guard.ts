import type { Db } from "../db.js";

export const DAILY_LIMIT_REPLY = "Llegué a mi límite de hoy. Vuelvo mañana.";
export const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const TIMEZONE = "America/Mexico_City";

/** Thrown instead of calling the provider while the killswitch is on. */
export class AiPausedError extends Error {
  constructor(public readonly reason: "daily_limit" | "cooldown") {
    super(reason === "daily_limit" ? "se alcanzó el tope diario de la IA" : "la IA está en pausa por límite del proveedor");
    this.name = "AiPausedError";
  }
}

export type AiGuard = {
  /** Call before every request to the provider. Counts it, or throws AiPausedError. */
  before(): void;
  /** Call when the provider keeps answering 429. Pauses all calls for the cooldown. */
  rateLimited(): void;
};

/** YYYY-MM-DD in Mexico City, so the count resets at local midnight. */
export function cdmxDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(d);
}

export function createAiGuard(p: {
  db: Db;
  /** Max provider calls per day. 0 means no cap. */
  dailyLimit: number;
  cooldownMs?: number;
  now?: () => Date;
  onLimitReached?: (limit: number) => void;
}): AiGuard {
  const now = p.now ?? (() => new Date());
  const cooldownMs = p.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  let cooldownUntil = 0;

  function noticeOnce(day: string): void {
    if (p.db.aiUsage.get(day).notified) return;
    p.db.aiUsage.markNotified(day);
    console.warn(`[ia] tope diario de ${p.dailyLimit} llamadas alcanzado; la IA queda en pausa hasta mañana`);
    p.onLimitReached?.(p.dailyLimit);
  }

  return {
    before() {
      const t = now();
      if (t.getTime() < cooldownUntil) throw new AiPausedError("cooldown");
      const day = cdmxDay(t);
      if (p.dailyLimit > 0 && p.db.aiUsage.get(day).calls >= p.dailyLimit) {
        noticeOnce(day);
        throw new AiPausedError("daily_limit");
      }
      const calls = p.db.aiUsage.increment(day);
      if (p.dailyLimit > 0 && calls >= p.dailyLimit) noticeOnce(day);
    },
    rateLimited() {
      cooldownUntil = now().getTime() + cooldownMs;
      console.warn(`[ia] el proveedor sigue rechazando por límite; pausa de ${Math.round(cooldownMs / 60000)} min`);
    },
  };
}
