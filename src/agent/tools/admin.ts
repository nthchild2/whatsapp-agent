import { Cron } from "croner";
import { jidToPhone, normalizePhone, phoneKey } from "../../phone.js";
import type { Job } from "../../db.js";
import type { Tool, ToolContext } from "./types.js";

export const TIMEZONE = "America/Mexico_City";
/** Mexico City has had a fixed UTC-6 offset since DST was abolished in 2022. */
const CDMX_OFFSET = "-06:00";
const OWNER_WORDS = new Set(["yo", "mi", "mí", "me", "dueño", "dueno"]);

export function computeNextRun(cron: string | null, runAt: string | null, now: Date): string | null {
  if (cron) return new Cron(cron, { timezone: TIMEZONE, paused: true }).nextRun(now)?.toISOString() ?? null;
  if (runAt && new Date(runAt) > now) return new Date(runAt).toISOString();
  return null;
}

const MIN_CRON_GAP_MS = 60 * 60 * 1000;

/**
 * Guards against crons that would fire in bursts (a common model mistake is
 * "* 14 * * *" for "every day at 2"). Returns an "Error: …" string or null.
 */
export function validateCron(expr: string, now: Date): string | null {
  if (expr.trim().split(/\s+/).length !== 5) {
    return `Error: usa un cron de 5 campos (minuto hora día mes día-de-semana), p. ej. "0 14 * * *".`;
  }
  let runs: Date[];
  try {
    runs = new Cron(expr, { timezone: TIMEZONE, paused: true }).nextRuns(4, now);
  } catch {
    return `Error: "${expr}" no es una expresión cron válida.`;
  }
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].getTime() - runs[i - 1].getTime() < MIN_CRON_GAP_MS) {
      return `Error: "${expr}" se ejecutaría más de una vez por hora. Para "a las 2" usa "0 14 * * *".`;
    }
  }
  return null;
}

export function upcomingRuns(cron: string, now: Date, n = 3): string[] {
  return new Cron(cron, { timezone: TIMEZONE, paused: true }).nextRuns(n, now).map((d) => formatCdmx(d.toISOString()));
}

export function formatCdmx(iso: string): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone: TIMEZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

type Recipient = { jid: string; name: string };

/** Resolves a name, phone or "yo" to a registered contact or the owner. */
export function resolveRecipient(ctx: ToolContext, who: string): Recipient | string {
  const q = who.trim();
  if (OWNER_WORDS.has(q.toLowerCase())) return { jid: ctx.ownerJid, name: "ti" };
  const digits = q.replace(/\D/g, "");
  if (digits.length >= 10) {
    if (phoneKey(digits) === phoneKey(jidToPhone(ctx.ownerJid))) return { jid: ctx.ownerJid, name: "ti" };
    const c = ctx.db.contacts.findByPhone(digits);
    return c ? { jid: c.jid, name: c.name } : `Error: el número ${q} no está en contactos. Agrégalo primero.`;
  }
  const matches = ctx.db.contacts.findByName(q);
  if (matches.length === 0) return `Error: no tengo a "${q}" en contactos.`;
  if (matches.length > 1) {
    return `Error: varios contactos coinciden: ${matches.map((c) => c.name).join(", ")}. Pregunta al dueño cuál.`;
  }
  return { jid: matches[0].jid, name: matches[0].name };
}

function nameFor(ctx: ToolContext, jid: string): string {
  if (jid === ctx.ownerJid) return "ti";
  return ctx.db.contacts.findByJid(jid)?.name ?? jidToPhone(jid);
}

function describeJob(ctx: ToolContext, j: Job): string {
  const when = j.cron ? `repetición cron "${j.cron}"` : "una sola vez";
  const next = j.nextRunAt ? formatCdmx(j.nextRunAt) : "—";
  return `#${j.id} → ${nameFor(ctx, j.targetJid)} (${j.kind}, ${when}); próxima: ${next}; contenido: "${j.content}"`;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const obj = (args: unknown): Record<string, unknown> => (args && typeof args === "object" ? (args as Record<string, unknown>) : {});

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[] = []) {
  // Tools without arguments omit `parameters`: some providers reject an empty object schema.
  const parameters = Object.keys(properties).length ? { parameters: { type: "object", properties, required } } : {};
  return { type: "function" as const, function: { name, description, ...parameters } };
}

const enviarMensaje: Tool = {
  definition: fn(
    "enviar_mensaje",
    "Manda un mensaje de WhatsApp a un contacto en nombre del dueño. Redacta 'texto' tal como debe leerlo el contacto.",
    {
      contacto: { type: "string", description: "Nombre del contacto o su número con código de país" },
      texto: { type: "string", description: "Mensaje final para el contacto" },
    },
    ["contacto", "texto"],
  ),
  async execute(args, ctx) {
    const a = obj(args);
    const contacto = str(a.contacto);
    const texto = str(a.texto);
    if (!contacto || !texto) return "Error: faltan 'contacto' o 'texto'.";
    const r = resolveRecipient(ctx, contacto);
    if (typeof r === "string") return r;
    ctx.outbox.send(r.jid, texto, "owner");
    ctx.outbox.send(ctx.ownerJid, `Le mandé a ${r.name}: ${texto}`, "chat");
    return "Enviado";
  },
};

const programarTarea: Tool = {
  definition: fn(
    "programar_tarea",
    "Programa un mensaje o una tarea. Usa 'cuando_cron' para repeticiones (cron de 5 campos en hora de Ciudad de México) o 'cuando_fecha' para una sola vez (ISO 8601, hora de Ciudad de México). Tipo 'texto' manda 'contenido' tal cual; tipo 'agente' le pide a la IA que redacte usando 'contenido' como instrucción.",
    {
      cuando_cron: { type: "string", description: 'Ej. "0 14 * * *" = todos los días a las 14:00' },
      cuando_fecha: { type: "string", description: 'Ej. "2026-11-27T09:30"' },
      destinatario: { type: "string", description: 'Nombre o número del contacto, o "yo" para el dueño' },
      tipo: { type: "string", enum: ["texto", "agente"] },
      contenido: { type: "string" },
    },
    ["destinatario", "tipo", "contenido"],
  ),
  async execute(args, ctx) {
    const a = obj(args);
    const cron = str(a.cuando_cron) ?? null;
    let fecha = str(a.cuando_fecha) ?? null;
    const destinatario = str(a.destinatario);
    const contenido = str(a.contenido);
    const tipo = a.tipo === "agente" ? "agente" : a.tipo === "texto" ? "texto" : null;
    if (!destinatario || !contenido || !tipo) return "Error: faltan 'destinatario', 'tipo' o 'contenido'.";
    if ((cron ? 1 : 0) + (fecha ? 1 : 0) !== 1) return "Error: indica exactamente uno: 'cuando_cron' o 'cuando_fecha'.";

    const now = new Date();
    let runAt: string | null = null;
    if (fecha) {
      if (!/(Z|[+-]\d\d:?\d\d)$/.test(fecha)) fecha += CDMX_OFFSET;
      const d = new Date(fecha);
      if (isNaN(d.getTime())) return `Error: no entiendo la fecha "${a.cuando_fecha}".`;
      if (d <= now) return "Error: esa fecha ya pasó.";
      runAt = d.toISOString();
    }
    if (cron) {
      const problem = validateCron(cron, now);
      if (problem) return problem;
    }
    const nextRunAt = computeNextRun(cron, runAt, now);
    if (!nextRunAt) return "Error: esa programación nunca se ejecutaría.";

    const r = resolveRecipient(ctx, destinatario);
    if (typeof r === "string") return r;
    const job = ctx.db.jobs.add({ cron, runAt, nextRunAt, targetJid: r.jid, kind: tipo, content: contenido });
    const upcoming = cron ? ` Próximas ejecuciones: ${upcomingRuns(cron, now).join("; ")}.` : "";
    return `Tarea #${job.id} creada. ${describeJob(ctx, job)}.${upcoming} Confírmale al dueño en palabras simples cuándo se ejecutará.`;
  },
};

const listarTareas: Tool = {
  definition: fn("listar_tareas", "Lista las tareas programadas activas.", {}),
  async execute(_args, ctx) {
    const jobs = ctx.db.jobs.listActive();
    return jobs.length ? jobs.map((j) => describeJob(ctx, j)).join("\n") : "No hay tareas programadas.";
  },
};

const cancelarTarea: Tool = {
  definition: fn("cancelar_tarea", "Cancela una tarea programada por su número.", { id: { type: "integer" } }, ["id"]),
  async execute(args, ctx) {
    const id = Number(obj(args).id);
    if (!Number.isInteger(id)) return "Error: falta el número de tarea.";
    return ctx.db.jobs.cancel(id) ? `Tarea #${id} cancelada.` : `Error: no hay una tarea activa #${id}.`;
  },
};

const agregarContacto: Tool = {
  definition: fn(
    "agregar_contacto",
    "Registra un contacto para que el bot pueda escribirle y contestarle.",
    {
      nombre: { type: "string" },
      telefono: { type: "string", description: "Con código de país, p. ej. +52 1 55 1234 5678" },
      notas: { type: "string" },
    },
    ["nombre", "telefono"],
  ),
  async execute(args, ctx) {
    const a = obj(args);
    const nombre = str(a.nombre);
    const telefono = str(a.telefono);
    if (!nombre || !telefono) return "Error: faltan 'nombre' o 'telefono'.";
    let digits: string;
    try {
      digits = normalizePhone(telefono);
    } catch (err) {
      return `Error: ${(err as Error).message}`;
    }
    const existing = ctx.db.contacts.findByPhone(digits);
    if (existing) return `Error: ese número ya está registrado como ${existing.name}.`;
    const jid = await ctx.channel.resolveJid(digits);
    if (!jid) return `Error: el número ${telefono} no tiene WhatsApp.`;
    const c = ctx.db.contacts.add({ name: nombre, phone: jidToPhone(jid), jid, notes: str(a.notas) });
    return `Contacto agregado: ${c.name} (+${c.phone}).`;
  },
};

const listarContactos: Tool = {
  definition: fn("listar_contactos", "Lista los contactos registrados.", {}),
  async execute(_args, ctx) {
    const all = ctx.db.contacts.list();
    return all.length
      ? all.map((c) => `${c.name} (+${c.phone})${c.notes ? ` — ${c.notes}` : ""}`).join("\n")
      : "No hay contactos registrados.";
  },
};

export const adminTools: Tool[] = [
  enviarMensaje,
  programarTarea,
  listarTareas,
  cancelarTarea,
  agregarContacto,
  listarContactos,
];
