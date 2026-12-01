import { describe, it, expect } from "vitest";
import type { ChatCompletionMessage, ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { runAgent, SATURATED_REPLY } from "../src/agent/loop.js";
import { createChat, type ChatFn } from "../src/agent/llm.js";
import type { Tool, ToolContext } from "../src/agent/tools/types.js";

const ctx = {} as ToolContext;

const text = (content: string): ChatCompletionMessage =>
  ({ role: "assistant", content, refusal: null }) as ChatCompletionMessage;
const call = (name: string, args: string): ChatCompletionMessage =>
  ({
    role: "assistant",
    content: null,
    refusal: null,
    tool_calls: [{ id: "c1", type: "function", function: { name, arguments: args } }],
  }) as ChatCompletionMessage;

function scripted(...replies: (ChatCompletionMessage | Error)[]) {
  const seen: ChatCompletionMessageParam[][] = [];
  const chat: ChatFn = async (messages) => {
    seen.push([...messages]);
    const r = replies.shift();
    if (!r) throw new Error("no more replies");
    if (r instanceof Error) throw r;
    return r;
  };
  return { chat, seen };
}

function echoTool(calls: unknown[]): Tool {
  return {
    definition: { type: "function", function: { name: "eco", parameters: { type: "object", properties: {} } } },
    async execute(args) {
      calls.push(args);
      return "ok";
    },
  };
}

const base = { system: "sys", history: [{ role: "user" as const, content: "hola" }], ctx };

describe("runAgent", () => {
  it("returns the model text when no tool is called", async () => {
    const { chat } = scripted(text("hola!"));
    expect(await runAgent({ ...base, chat, tools: [] })).toBe("hola!");
  });

  it("runs a tool with parsed args and returns the follow-up text", async () => {
    const calls: unknown[] = [];
    const { chat, seen } = scripted(call("eco", '{"x":1}'), text("listo"));
    expect(await runAgent({ ...base, chat, tools: [echoTool(calls)] })).toBe("listo");
    expect(calls).toEqual([{ x: 1 }]);
    expect(seen[1].at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1", content: "ok" });
  });

  it("reports malformed tool arguments back to the model and keeps going", async () => {
    const calls: unknown[] = [];
    const { chat, seen } = scripted(call("eco", "{no json"), text("perdón"));
    expect(await runAgent({ ...base, chat, tools: [echoTool(calls)] })).toBe("perdón");
    expect(calls).toEqual([]);
    expect(String(seen[1].at(-1)?.content)).toMatch(/^Error:/);
  });

  it("refuses a tool that is not in the allowed set", async () => {
    const calls: unknown[] = [];
    const { chat, seen } = scripted(call("enviar_mensaje", "{}"), text("no puedo"));
    expect(await runAgent({ ...base, chat, tools: [echoTool(calls)] })).toBe("no puedo");
    expect(calls).toEqual([]);
    expect(String(seen[1].at(-1)?.content)).toMatch(/^Error:/);
  });

  it("answers with the saturated reply when the model call fails", async () => {
    const err = Object.assign(new Error("rate limited"), { status: 429 });
    const { chat } = scripted(err);
    expect(await runAgent({ ...base, chat, tools: [] })).toBe(SATURATED_REPLY);
    expect(SATURATED_REPLY).toBe("Ando saturado, intenta en un rato.");
  });

  it("gives up with the saturated reply after max rounds of tool calls", async () => {
    const calls: unknown[] = [];
    const { chat } = scripted(call("eco", "{}"), call("eco", "{}"));
    expect(await runAgent({ ...base, chat, tools: [echoTool(calls)], maxRounds: 2 })).toBe(SATURATED_REPLY);
  });
});

describe("createChat", () => {
  it("retries 429s and returns the message once the provider answers", async () => {
    let attempts = 0;
    const client = {
      chat: {
        completions: {
          create: async () => {
            attempts++;
            if (attempts < 3) throw Object.assign(new Error("429"), { status: 429 });
            return { choices: [{ message: text("ya") }] };
          },
        },
      },
    };
    const chat = createChat({ baseUrl: "x", apiKey: "k", model: "m" }, { client, sleep: async () => {} });
    expect((await chat([], [])).content).toBe("ya");
    expect(attempts).toBe(3);
  });

  it("gives up after 3 attempts", async () => {
    const client = {
      chat: { completions: { create: async () => Promise.reject(Object.assign(new Error("429"), { status: 429 })) } },
    };
    const chat = createChat({ baseUrl: "x", apiKey: "k", model: "m" }, { client, sleep: async () => {} });
    await expect(chat([], [])).rejects.toThrow();
  });
});
