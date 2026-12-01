import { jidToPhone } from "../../phone.js";
import type { Tool } from "./types.js";

const pasarAlDueno: Tool = {
  definition: {
    type: "function",
    function: {
      name: "pasar_al_dueno",
      description:
        "Reenvía al dueño, palabra por palabra, el mensaje del contacto. Úsala para todo lo que no esté en los reportes.",
      parameters: {
        type: "object",
        properties: { mensaje: { type: "string", description: "Lo que escribió el contacto, textual" } },
        required: ["mensaje"],
      },
    },
  },
  async execute(args, ctx) {
    const mensaje = (args as { mensaje?: unknown })?.mensaje;
    if (typeof mensaje !== "string" || !mensaje.trim()) return "Error: falta 'mensaje'.";
    const name = ctx.db.contacts.findByJid(ctx.senderJid)?.name ?? `+${jidToPhone(ctx.senderJid)}`;
    ctx.outbox.send(ctx.ownerJid, `${name} dice: ${mensaje.trim()}`, "relay");
    return "Reenviado al dueño";
  },
};

export const contactTools: Tool[] = [pasarAlDueno];
