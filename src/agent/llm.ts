import OpenAI from "openai";
import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions.js";
import type { Config } from "../config.js";
import type { AiGuard } from "./guard.js";

export type ChatFn = (
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
) => Promise<ChatCompletionMessage>;

type CompletionsClient = {
  chat: {
    completions: {
      create(body: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming): Promise<{
        choices: { message: ChatCompletionMessage }[];
      }>;
    };
  };
};

const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 30_000;

/** Our loop does the retrying; the SDK's own retries would multiply quota use and delays. */
export function clientOptions(cfg: Config["ai"]) {
  return { baseURL: cfg.baseUrl, apiKey: cfg.apiKey, maxRetries: 0, timeout: REQUEST_TIMEOUT_MS };
}
const RETRY_DELAY_MS = 2000;

export function createChat(
  cfg: Config["ai"],
  opts: { client?: CompletionsClient; sleep?: (ms: number) => Promise<void>; guard?: AiGuard } = {},
): ChatFn {
  const client: CompletionsClient = opts.client ?? new OpenAI(clientOptions(cfg));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return async (messages, tools) => {
    for (let attempt = 1; ; attempt++) {
      // Throws AiPausedError instead of calling the provider while the killswitch is on.
      opts.guard?.before();
      try {
        const res = await client.chat.completions.create({
          model: cfg.model,
          messages,
          ...(tools.length ? { tools } : {}),
        });
        const message = res.choices[0]?.message;
        if (!message) throw new Error("El modelo no devolvió respuesta");
        return message;
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 429 && attempt < MAX_ATTEMPTS) {
          console.warn(`[llm] límite de uso, reintento ${attempt}/${MAX_ATTEMPTS - 1}`);
          await sleep(RETRY_DELAY_MS * attempt);
          continue;
        }
        if (status === 429) opts.guard?.rateLimited();
        throw err;
      }
    }
  };
}
