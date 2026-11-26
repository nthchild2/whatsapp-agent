import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { openDb, type Db } from "../src/db.js";
import { Outbox } from "../src/outbox.js";
import { adminTools, computeNextRun } from "../src/agent/tools/admin.js";
import { contactTools } from "../src/agent/tools/contact.js";
import type { Tool, ToolContext } from "../src/agent/tools/types.js";

const OWNER = "5215500000000@s.whatsapp.net";
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };
const MAXIMILIANO = { name: "Maximiliano", phone: "5215522222222", jid: "5215522222222@s.whatsapp.net" };

let db: Db;
let ctx: ToolContext;
const tool = (set: Tool[], name: string) => set.find((t) => t.definition.function.name === name)!;
const queued = () => db.outbox.pending().map((i) => ({ jid: i.jid, text: i.text }));

beforeEach(() => {
  db = openDb(":memory:");
  // Port never called: drain is a no-op because sendText throws before anything is marked sent.
  const outbox = new Outbox(db, { sendText: () => Promise.reject(new Error("offline")), setTyping: async () => {} }, {
    sleep: async () => {},
  });
  ctx = {
    db,
    outbox,
    channel: { resolveJid: async (p) => (p.startsWith("52") ? `${p}@s.whatsapp.net` : null) },
    ownerJid: OWNER,
    senderJid: OWNER,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("enviar_mensaje", () => {
  it("queues the text to the contact and echoes the exact text to the owner", async () => {
    db.contacts.add(MAXI);
    const r = await tool(adminTools, "enviar_mensaje").execute({ contacto: "maxi", texto: "Llego tarde" }, ctx);
    expect(r).toBe("Enviado");
    expect(queued()).toEqual([
      { jid: MAXI.jid, text: "Llego tarde" },
      { jid: OWNER, text: "Le mandé a Maxi: Llego tarde" },
    ]);
  });

  it("sends nothing when the name matches several contacts", async () => {
    db.contacts.add(MAXI);
    db.contacts.add(MAXIMILIANO);
    const r = await tool(adminTools, "enviar_mensaje").execute({ contacto: "max", texto: "hola" }, ctx);
    expect(r).toMatch(/^Error: varios contactos coinciden: Maxi, Maximiliano/);
    expect(queued()).toEqual([]);
  });

  it("sends nothing to someone who is not a contact", async () => {
    const r = await tool(adminTools, "enviar_mensaje").execute({ contacto: "Pedro", texto: "hola" }, ctx);
    expect(r).toMatch(/^Error: no tengo a "Pedro"/);
    expect(queued()).toEqual([]);
  });
});

describe("programar_tarea", () => {
  it("computes the next run in Mexico City time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-26T19:00:00Z")); // 13:00 CDMX
    db.contacts.add(MAXI);
    const r = await tool(adminTools, "programar_tarea").execute(
      { cuando_cron: "0 14 * * *", destinatario: "Maxi", tipo: "texto", contenido: "hola" },
      ctx,
    );
    expect(r).toMatch(/Tarea #1/);
    expect(db.jobs.listActive()[0]).toMatchObject({ nextRunAt: "2026-11-26T20:00:00.000Z", targetJid: MAXI.jid });
  });

  it("rejects an invalid cron expression", async () => {
    db.contacts.add(MAXI);
    const r = await tool(adminTools, "programar_tarea").execute(
      { cuando_cron: "todos los días", destinatario: "Maxi", tipo: "texto", contenido: "hola" },
      ctx,
    );
    expect(r).toMatch(/^Error/);
    expect(db.jobs.listActive()).toEqual([]);
  });

  it("schedules a one-off reminder for the owner, reading a date without offset as Mexico City time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-26T19:00:00Z"));
    const r = await tool(adminTools, "programar_tarea").execute(
      { cuando_fecha: "2026-11-27T09:30", destinatario: "yo", tipo: "texto", contenido: "llamar al doctor" },
      ctx,
    );
    expect(r).toMatch(/Tarea #1/);
    expect(db.jobs.listActive()[0]).toMatchObject({ nextRunAt: "2026-11-27T15:30:00.000Z", targetJid: OWNER, cron: null });
  });

  it("rejects a date in the past", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-26T19:00:00Z"));
    const r = await tool(adminTools, "programar_tarea").execute(
      { cuando_fecha: "2026-11-25T09:30:00-06:00", destinatario: "yo", tipo: "texto", contenido: "x" },
      ctx,
    );
    expect(r).toMatch(/^Error/);
  });
});

describe("other admin tools", () => {
  it("lists and cancels tasks", async () => {
    db.contacts.add(MAXI);
    await tool(adminTools, "programar_tarea").execute(
      { cuando_cron: "0 14 * * *", destinatario: "Maxi", tipo: "texto", contenido: "hola" },
      ctx,
    );
    expect(await tool(adminTools, "listar_tareas").execute({}, ctx)).toMatch(/#1.*Maxi/s);
    expect(await tool(adminTools, "cancelar_tarea").execute({ id: 1 }, ctx)).toMatch(/cancelada/);
    expect(await tool(adminTools, "cancelar_tarea").execute({ id: 1 }, ctx)).toMatch(/^Error/);
  });

  it("adds a contact using the canonical WhatsApp number", async () => {
    const r = await tool(adminTools, "agregar_contacto").execute({ nombre: "Maxi", telefono: "+52 1 55 1111 1111" }, ctx);
    expect(r).toMatch(/Maxi/);
    expect(db.contacts.findByName("maxi")[0]).toMatchObject({ jid: MAXI.jid, phone: MAXI.phone });
    expect(await tool(adminTools, "listar_contactos").execute({}, ctx)).toMatch(/Maxi/);
  });

  it("refuses a number without WhatsApp", async () => {
    const r = await tool(adminTools, "agregar_contacto").execute({ nombre: "X", telefono: "+1 415 523 8886" }, ctx);
    expect(r).toMatch(/^Error/);
  });
});

describe("contact tools", () => {
  it("only exposes pasar_al_dueno", () => {
    expect(contactTools.map((t) => t.definition.function.name)).toEqual(["pasar_al_dueno"]);
  });

  it("relays the contact's words to the owner", async () => {
    db.contacts.add(MAXI);
    const r = await tool(contactTools, "pasar_al_dueno").execute({ mensaje: "hola" }, { ...ctx, senderJid: MAXI.jid });
    expect(r).toBe("Reenviado al dueño");
    expect(queued()).toEqual([{ jid: OWNER, text: "Maxi dice: hola" }]);
  });
});

describe("computeNextRun", () => {
  it("returns null for a one-off job that already ran", () => {
    expect(computeNextRun(null, null, new Date())).toBeNull();
  });
});
