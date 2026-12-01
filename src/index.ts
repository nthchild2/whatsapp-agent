import "dotenv/config";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { Outbox } from "./outbox.js";
import { createBaileysChannel } from "./channel/baileys.js";
import { createAiGuard } from "./agent/guard.js";
import { createChat } from "./agent/llm.js";
import { createRouter } from "./router.js";
import { createScheduler } from "./scheduler.js";
import { createHttpApp } from "./http.js";

async function main(): Promise<void> {
  const config = loadConfig();
  mkdirSync(config.dataDir, { recursive: true });

  const db = openDb(join(config.dataDir, "agent.db"));
  const channel = createBaileysChannel(join(config.dataDir, "auth"));
  const outbox = new Outbox(db, channel);

  // HTTP first, so /health answers while WhatsApp is still linking. /send only queues.
  const app = createHttpApp({ db, outbox, sendToken: config.sendToken, status: channel.status });
  app.listen(config.port, () => console.log(`[http] escuchando en :${config.port}`));

  await channel.start();
  console.log("[canal] esperando conexión con WhatsApp (si es la primera vez, escanea el QR)…");
  while (channel.status() !== "connected") {
    if (channel.status() === "logged_out") throw new Error("WhatsApp cerró la sesión; vuelve a vincular el número");
    await new Promise((r) => setTimeout(r, 1000));
  }

  const ownerJid = await channel.resolveJid(config.ownerPhone);
  if (!ownerJid) throw new Error(`OWNER_PHONE (+${config.ownerPhone}) no tiene WhatsApp`);

  // Killswitch: daily cap on AI calls, plus a pause when the provider keeps rejecting.
  const guard = createAiGuard({
    db,
    dailyLimit: config.aiDailyLimit,
    onLimitReached: (limit) =>
      outbox.send(
        ownerJid,
        `Llegué al tope de ${limit} llamadas a la IA por hoy. Dejo de contestar con IA hasta mañana; los mensajes fijos programados y /send siguen funcionando.`,
        "chat",
      ),
  });
  const chat = createChat(config.ai, { guard });

  channel.onMessage(
    createRouter({
      db,
      outbox,
      chat,
      channel,
      ownerPhone: config.ownerPhone,
      ownerJid,
      historyLimit: config.historyLimit,
    }),
  );
  outbox.start();
  createScheduler({ db, outbox, chat, ownerJid, historyLimit: config.historyLimit, channel }).start();
  console.log(`[agente] listo. Dueño: +${config.ownerPhone}. Modelo: ${config.ai.model}. Tope diario de IA: ${config.aiDailyLimit || "sin tope"}`);

  const stop = () => {
    console.log("[agente] apagando");
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((err) => {
  console.error("[agente] error fatal:", err);
  process.exit(1);
});
