export interface Config {
  ownerPhone: string;
  sendToken: string;
  ai: { baseUrl: string; apiKey: string; model: string };
  /** Max calls to the AI provider per day; 0 means no cap. */
  aiDailyLimit: number;
  dataDir: string;
  port: number;
  historyLimit: number;
  timezone: "America/Mexico_City";
}

const GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";
const REQUIRED = ["OWNER_PHONE", "SEND_TOKEN", "AI_API_KEY", "AI_MODEL"] as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing = REQUIRED.filter((k) => !env[k]?.trim());
  if (missing.length) {
    throw new Error(`Faltan variables de entorno: ${missing.join(", ")}`);
  }
  const sendToken = env.SEND_TOKEN!.trim();
  if (sendToken.length < 32) {
    throw new Error("SEND_TOKEN debe tener al menos 32 caracteres");
  }
  const rawLimit = env.AI_DAILY_LIMIT?.trim() || "200";
  if (!/^\d+$/.test(rawLimit)) {
    throw new Error("AI_DAILY_LIMIT debe ser un número entero (0 = sin tope)");
  }
  return {
    ownerPhone: env.OWNER_PHONE!.replace(/\D/g, ""),
    sendToken,
    ai: {
      baseUrl: env.AI_BASE_URL?.trim() || GEMINI_OPENAI_URL,
      apiKey: env.AI_API_KEY!.trim(),
      model: env.AI_MODEL!.trim(),
    },
    aiDailyLimit: parseInt(rawLimit, 10),
    dataDir: env.DATA_DIR?.trim() || "./data",
    port: parseInt(env.PORT || "3001", 10),
    historyLimit: parseInt(env.HISTORY_LIMIT || "40", 10),
    timezone: "America/Mexico_City",
  };
}
