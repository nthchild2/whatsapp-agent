import type { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { AiPausedError, DAILY_LIMIT_REPLY } from "./guard.js";
import type { ChatFn } from "./llm.js";
import type { Tool, ToolContext } from "./tools/types.js";

export const SATURATED_REPLY = "Ando saturado, intenta en un rato.";
const EMPTY_REPLY = "No te entendí, ¿me lo repites?";

export async function runAgent(p: {
  chat: ChatFn;
  system: string;
  history: ChatCompletionMessageParam[];
  tools: Tool[];
  ctx: ToolContext;
  maxRounds?: number;
}): Promise<string> {
  const maxRounds = p.maxRounds ?? 5;
  const byName = new Map(p.tools.map((t) => [t.definition.function.name, t]));
  const definitions = p.tools.map((t) => t.definition);
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: p.system }, ...p.history];

  for (let round = 0; round < maxRounds; round++) {
    let reply;
    try {
      reply = await p.chat(messages, definitions);
    } catch (err) {
      console.error("[agente] fallo del modelo:", (err as Error).message);
      if (err instanceof AiPausedError && err.reason === "daily_limit") return DAILY_LIMIT_REPLY;
      return SATURATED_REPLY;
    }
    messages.push(reply);

    if (!reply.tool_calls?.length) return reply.content?.trim() || EMPTY_REPLY;

    for (const call of reply.tool_calls) {
      messages.push({ role: "tool", tool_call_id: call.id, content: await runTool(call.function, byName, p.ctx) });
    }
  }
  console.error(`[agente] se agotaron ${maxRounds} rondas de herramientas`);
  return SATURATED_REPLY;
}

async function runTool(
  fn: { name: string; arguments: string },
  byName: Map<string, Tool>,
  ctx: ToolContext,
): Promise<string> {
  const tool = byName.get(fn.name);
  if (!tool) return `Error: la herramienta "${fn.name}" no está disponible aquí.`;
  let args: unknown;
  try {
    args = fn.arguments ? JSON.parse(fn.arguments) : {};
  } catch {
    return "Error: los argumentos no son JSON válido. Vuelve a intentarlo.";
  }
  try {
    return await tool.execute(args, ctx);
  } catch (err) {
    console.error(`[agente] la herramienta ${fn.name} falló:`, err);
    return `Error: ${(err as Error).message}`;
  }
}
