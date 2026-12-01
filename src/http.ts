import { createHash, timingSafeEqual } from "node:crypto";
import express, { type Request } from "express";
import type { Contact, Db } from "./db.js";
import type { Outbox } from "./outbox.js";

const MAX_MESSAGES = 30;

export type HttpDeps = {
  db: Db;
  outbox: Outbox;
  sendToken: string;
  status: () => string;
};

const digest = (s: string) => createHash("sha256").update(s).digest();

function authorized(req: Request, token: string): boolean {
  const header = req.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Compare fixed-length digests so length differences don't leak through timing.
  return timingSafeEqual(digest(given), digest(token));
}

function findRecipient(db: Db, to: string): Contact | string {
  const digits = to.replace(/\D/g, "");
  if (digits.length >= 10) {
    return db.contacts.findByPhone(digits) ?? `"${to}" no está en contactos`;
  }
  const matches = db.contacts.findByName(to);
  if (matches.length === 1) return matches[0];
  return matches.length === 0
    ? `"${to}" no está en contactos`
    : `"${to}" coincide con varios contactos: ${matches.map((c) => c.name).join(", ")}`;
}

export function createHttpApp(deps: HttpDeps): express.Express {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  const startedAt = Date.now();

  app.post("/send", (req, res) => {
    if (!authorized(req, deps.sendToken)) {
      res.status(401).json({ error: "token inválido" });
      return;
    }
    const { to, messages } = (req.body ?? {}) as { to?: unknown; messages?: unknown };
    if (typeof to !== "string" || !to.trim()) {
      res.status(400).json({ error: "falta 'to'" });
      return;
    }
    if (
      !Array.isArray(messages) ||
      messages.length === 0 ||
      messages.length > MAX_MESSAGES ||
      !messages.every((m) => typeof m === "string" && m.trim())
    ) {
      res.status(400).json({ error: `'messages' debe ser una lista de 1 a ${MAX_MESSAGES} textos no vacíos` });
      return;
    }
    const recipient = findRecipient(deps.db, to);
    if (typeof recipient === "string") {
      res.status(400).json({ error: recipient });
      return;
    }
    const id = deps.db.reports.add(recipient.jid, messages as string[]);
    for (const m of messages as string[]) deps.outbox.send(recipient.jid, m, "send");
    console.log(`[http] /send: ${messages.length} mensajes para ${recipient.name} (reporte #${id})`);
    res.status(202).json({ id });
  });

  app.get("/health", (_req, res) => {
    res.json({ whatsapp: deps.status(), uptime: Math.round((Date.now() - startedAt) / 1000) });
  });

  return app;
}
