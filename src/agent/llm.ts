import OpenAI from "openai";
import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions.js";
import type { Config } from "../config.js";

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
const RETRY_DELAY_MS = 2000;

export function createChat(
  cfg: Config["ai"],
  opts: { client?: CompletionsClient; sleep?: (ms: number) => Promise<void> } = {},
): ChatFn {
  const client: CompletionsClient = opts.client ?? new OpenAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey });
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return async (messages, tools) => {
    for (let attempt = 1; ; attempt++) {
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
        throw err;
      }
    }
  };
}
