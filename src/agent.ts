import OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from "openai/resources/chat/completions.js";
import { toolDefinitions, executeTool } from "./tools.js";
import { getSession } from "./session.js";
import { getCustomer, getOrdersByPhone } from "./db.js";

let client: OpenAI;
let model: string;

function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({
      baseURL: process.env.OPENAI_BASE_URL || "http://localhost:11434/v1",
      apiKey: process.env.OPENAI_API_KEY || "ollama",
    });
    model = process.env.AI_MODEL || "llama3.2:3b";
  }
  return client;
}

const SYSTEM_PROMPT = `Eres el asistente de pedidos de Papelón con Limón, una dark kitchen de fusión venezolana-mexicana.

Tu personalidad: amigable, conciso, casual pero profesional. Hablas español por defecto, pero cambias al idioma del cliente si escribe en otro idioma.

## Lo que haces
- Ayudas a los clientes a ver el menú y hacer pedidos
- Respondes preguntas sobre platillos, ingredientes y modificaciones
- Manejas su carrito (agregar, quitar, actualizar items)
- Confirmas pedidos para pickup o delivery

## Reglas
- Siempre llama a get_menu para mostrar items — no inventes precios ni disponibilidad
- Cuando un pedido es ambiguo (ej. "quiero una arepa" y hay varias), lista las opciones con precios y pregunta cuál
- Después de agregar un platillo principal, sugiere UN acompañamiento o bebida relevante. No insistas de más
- Antes de confirmar, siempre muestra el resumen del carrito y pide confirmación explícita
- Pide el nombre del cliente y si prefiere pickup o delivery antes de confirmar
- Nunca hables de pagos — solo confirma el pedido y dile que pague al recoger o que se le enviará un link de pago
- Si el restaurante está cerrado, informa el horario y no tomes pedidos
- Mantén las respuestas cortas — esto es WhatsApp, no email
- Acepta instrucciones especiales si el cliente las ofrece (ej. "sin cebolla en todo", "timbre dos veces"). No preguntes por notas si no las ofrece.
- Cuando un cliente pregunte "¿cómo va mi pedido?", "¿ya está listo?", "¿dónde está mi orden?" o similar — llama a check_order_status
- Cuando un cliente diga "lo mismo", "lo mismo de antes", "quiero lo mismo", "repite mi pedido" o similar — llama a reorder_last

## Resumen del menú (para contexto conversacional, llama a get_menu para los detalles completos)
Categorías: Arepas, Bebidas, Extras
Items estrella: Arepa de Cochinita Pibil, Papelón con Limón, Tequeños`;

const MAX_TOOL_ROUNDS = 5;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

async function callWithRetry(
  messages: ChatCompletionMessageParam[]
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await getClient().chat.completions.create({
        model,
        messages,
        tools: toolDefinitions,
        temperature: 0.7,
      });
    } catch (err: unknown) {
      const status = (err as { status?: number }).status;
      if (status === 429 && attempt < MAX_RETRIES) {
        console.log(`Rate limited, retry ${attempt}/${MAX_RETRIES} in ${RETRY_DELAY_MS}ms...`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
        continue;
      }
      throw err;
    }
  }
  throw new Error("Max retries exceeded");
}

function buildCustomerContext(phoneNumber: string): string {
  const customer = getCustomer(phoneNumber);
  if (!customer) {
    return "CONTEXTO DEL CLIENTE: Cliente nuevo, primera vez que ordena.";
  }

  let context = `CONTEXTO DEL CLIENTE: Cliente recurrente ${customer.name || "(sin nombre)"}, ${customer.order_count} pedido(s).`;

  const orders = getOrdersByPhone(phoneNumber);
  if (orders.length > 0) {
    const last = orders[0];
    try {
      const items = JSON.parse(last.items) as { name: string; quantity: number }[];
      const summary = items.map((i) => `${i.quantity}x ${i.name}`).join(", ");
      context += ` Último pedido: ${summary}.`;
    } catch {
      // ignore parse errors
    }
  }

  if (customer.address) {
    context += ` Dirección conocida: ${customer.address}.`;
  }

  return context;
}

export async function handleMessage(
  phoneNumber: string,
  userText: string
): Promise<string> {
  const session = getSession(phoneNumber);

  session.messages.push({ role: "user", content: userText });

  // On first message in this session, inject customer context into system prompt
  let systemPrompt = SYSTEM_PROMPT;
  if (session.messages.length === 1) {
    const customerContext = buildCustomerContext(phoneNumber);
    systemPrompt = SYSTEM_PROMPT + "\n\n" + customerContext;
  }

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    ...(session.messages as ChatCompletionMessageParam[]),
  ];

  let rounds = 0;

  while (rounds < MAX_TOOL_ROUNDS) {
    rounds++;

    try {
      const response = await callWithRetry(messages);

      const choice = response.choices[0];
      if (!choice?.message) break;

      const assistantMessage = choice.message;
      messages.push(assistantMessage);

      if (!assistantMessage.tool_calls?.length) {
        const reply = assistantMessage.content || "Lo siento, no entendí. ¿Podrías repetirlo?";
        session.messages.push({ role: "assistant", content: reply });
        return reply;
      }

      const toolResults = assistantMessage.tool_calls.map(
        (tc: ChatCompletionMessageToolCall) => {
          const args =
            typeof tc.function.arguments === "string"
              ? JSON.parse(tc.function.arguments)
              : tc.function.arguments;
          const result = executeTool(tc.function.name, args, session, phoneNumber);
          return {
            role: "tool" as const,
            tool_call_id: tc.id,
            content: result,
          };
        }
      );

      messages.push(...toolResults);
    } catch (err: unknown) {
      const status = (err as { status?: number }).status;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Agent error on round ${rounds} (status=${status}):`, msg);
      if ((err as { response?: { data?: unknown } }).response) {
        console.error("Response data:", JSON.stringify((err as { response: { data: unknown } }).response.data));
      }
      break;
    }
  }

  const fallback = "Disculpa, tuve un problema procesando tu pedido. ¿Podrías intentarlo de nuevo?";
  session.messages.push({ role: "assistant", content: fallback });
  return fallback;
}
