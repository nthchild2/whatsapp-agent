import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
  type WAVersion,
} from "baileys";
import { pino } from "pino";
import qrcode from "qrcode-terminal";
import { jidToPhone } from "../phone.js";
import type { Channel, ChannelStatus, Incoming } from "./types.js";
import { createDispatcher } from "./dispatcher.js";

const MEDIA_KEYS = [
  "imageMessage",
  "videoMessage",
  "audioMessage",
  "documentMessage",
  "documentWithCaptionMessage",
  "stickerMessage",
  "locationMessage",
  "liveLocationMessage",
  "contactMessage",
  "contactsArrayMessage",
  "ptvMessage",
] as const;

/** Turns a raw Baileys message into something the router understands, or null to ignore it. */
export function parseIncoming(msg: WAMessage): Incoming | null {
  const key = msg.key;
  if (!key || key.fromMe) return null;
  const remote = key.remoteJid ?? undefined;
  if (!remote) return null;
  if (isJidGroup(remote) || isJidStatusBroadcast(remote) || isJidBroadcast(remote) || isJidNewsletter(remote)) {
    return null;
  }

  let pnJid: string | undefined;
  if (isPnUser(remote)) pnJid = remote;
  else if (isLidUser(remote) && key.remoteJidAlt && isPnUser(key.remoteJidAlt)) pnJid = key.remoteJidAlt;
  if (!pnJid) {
    console.warn(`[canal] mensaje de ${remote} sin número de teléfono; se ignora`);
    return null;
  }

  const content = normalizeMessageContent(msg.message);
  if (!content) return null;
  const jid = jidNormalizedUser(pnJid);
  const phone = jidToPhone(jid);

  const text = content.conversation ?? content.extendedTextMessage?.text ?? undefined;
  if (text) return { jid, phone, kind: "text", text };
  if (MEDIA_KEYS.some((k) => content[k])) return { jid, phone, kind: "other" };
  return null;
}

/** Messages queued while the bot was offline arrive as "append"; answer those if recent. */
export const MAX_OFFLINE_AGE_S = 12 * 3600;

function toSeconds(ts: WAMessage["messageTimestamp"]): number {
  if (typeof ts === "number") return ts;
  if (ts && typeof (ts as { toNumber?: () => number }).toNumber === "function") return (ts as { toNumber(): number }).toNumber();
  return Number(ts ?? 0);
}

export function acceptUpsert(type: string, msg: WAMessage, nowMs: number): boolean {
  if (type === "notify") return true;
  if (type !== "append") return false;
  const ts = toSeconds(msg.messageTimestamp);
  return ts > 0 && nowMs / 1000 - ts <= MAX_OFFLINE_AGE_S;
}

const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL ?? "warn" });

type VersionSource = () => Promise<{ version: WAVersion; isLatest: boolean }>;

/**
 * WhatsApp rejects connections (code 405) from clients announcing an old WhatsApp Web
 * version, and the one bundled with the library goes stale within weeks. Ask each source
 * for the current version; undefined means none answered and the library default is used.
 */
export async function pickWaVersion(sources: VersionSource[]): Promise<WAVersion | undefined> {
  for (const source of sources) {
    try {
      const { version, isLatest } = await source();
      if (isLatest) return version;
    } catch {
      // try the next source
    }
  }
  return undefined;
}

const VERSION_SOURCES: VersionSource[] = [() => fetchLatestWaWebVersion({}), () => fetchLatestBaileysVersion({})];

export function createBaileysChannel(authDir: string): Channel {
  let sock: WASocket | null = null;
  let state: ChannelStatus = "connecting";
  const dispatcher = createDispatcher();
  let retry = 0;

  async function connect(): Promise<void> {
    const { state: auth, saveCreds } = await useMultiFileAuthState(authDir);
    const version = await pickWaVersion(VERSION_SOURCES);
    if (!version) console.warn("[canal] no pude consultar la versión actual de WhatsApp Web; uso la de la librería");
    const s = makeWASocket({
      auth,
      ...(version ? { version } : {}),
      logger,
      browser: Browsers.ubuntu("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    sock = s;

    s.ev.on("creds.update", saveCreds);

    s.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        console.log("[canal] Escanea este QR desde WhatsApp > Dispositivos vinculados:");
        qrcode.generate(qr, { small: true });
      }
      if (connection === "open") {
        state = "connected";
        retry = 0;
        console.log("[canal] conectado a WhatsApp");
      }
      if (connection === "close") {
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          state = "logged_out";
          console.error("[canal] WhatsApp cerró la sesión. Borra la carpeta de sesión y vuelve a vincular.");
          return;
        }
        state = "connecting";
        const wait = Math.min(60_000, 2_000 * 2 ** retry++);
        console.warn(`[canal] conexión cerrada (código ${code}); reintento en ${wait / 1000}s`);
        setTimeout(() => void connect(), wait);
      }
    });

    s.ev.on("messages.upsert", async ({ messages, type }) => {
      const now = Date.now();
      for (const m of messages) {
        if (!acceptUpsert(type, m, now)) continue;
        const incoming = parseIncoming(m);
        if (!incoming) continue;
        try {
          await dispatcher.push(incoming);
        } catch (err) {
          console.error("[canal] error procesando mensaje:", err);
        }
      }
    });
  }

  function live(): WASocket {
    if (!sock || state !== "connected") throw new Error("WhatsApp no está conectado");
    return sock;
  }

  return {
    start: connect,
    onMessage(h) {
      void dispatcher.setHandler(h).catch((err) => console.error("[canal] error procesando mensajes pendientes:", err));
    },
    status: () => state,
    async sendText(jid, text) {
      await live().sendMessage(jid, { text });
    },
    async setTyping(jid) {
      await live().sendPresenceUpdate("composing", jid);
    },
    async resolveJid(phone) {
      const [res] = (await live().onWhatsApp(phone)) ?? [];
      return res?.exists ? jidNormalizedUser(res.jid) : null;
    },
  };
}
