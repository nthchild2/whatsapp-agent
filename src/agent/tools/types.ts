import type { ChatCompletionTool } from "openai/resources/chat/completions.js";
import type { Channel } from "../../channel/types.js";
import type { Db } from "../../db.js";
import type { Outbox } from "../../outbox.js";

export type ToolContext = {
  db: Db;
  outbox: Outbox;
  channel: Pick<Channel, "resolveJid">;
  ownerJid: string;
  senderJid: string;
};

export type Tool = {
  definition: ChatCompletionTool;
  /** Returns text for the model. Expected failures start with "Error:". */
  execute(args: unknown, ctx: ToolContext): Promise<string>;
};
