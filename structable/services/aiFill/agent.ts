/**
 * One question to the model, which may use tools (search, read) for a few rounds, then answers as JSON of a given
 * shape. Small models sometimes answer in words when done: they are then asked once more, held to the shape.
 */
import type { ChatMessage, ChatModel, ToolCallRequest, ToolSpec } from './chatModel';
import { jsonIn } from './prompts';

export type Question<T> = {
  model: ChatModel;
  system: string;
  prompt: string;
  /** None: the model answers at once. */
  tools: ToolSpec[];
  runTool: (call: ToolCallRequest) => Promise<string>;
  schema: object;
  /** The answer read; null when it is not one (wrong shape). */
  read: (json: unknown) => T | null;
  /** Rounds of tool use before the model must answer. */
  maxRounds: number;
  signal: AbortSignal;
};

const ANSWER_NOW = 'Now give your answer as the JSON asked for, and nothing else.';

/** The model's answer (null when it gave none in the shape asked for). */
export async function ask<T>(question: Question<T>): Promise<T | null> {
  const { model, tools, runTool, schema, read, signal } = question;
  const conversation: ChatMessage[] = [{ role: 'system', content: question.system }, { role: 'user', content: question.prompt }];
  for (let round = 0; tools.length > 0 && round < question.maxRounds; round++) {
    const reply = await model.chat({ messages: [...conversation], tools }, signal);
    conversation.push(reply.message);
    if (reply.toolCalls.length === 0) {
      const answer = read(jsonIn(reply.content));
      if (answer !== null) return answer;
      break;
    }
    for (const call of reply.toolCalls) {
      signal.throwIfAborted();
      conversation.push({ role: 'tool', content: await runTool(call), tool_name: call.name });
    }
  }
  signal.throwIfAborted();
  const final = await model.chat({ messages: [...conversation, { role: 'user', content: ANSWER_NOW }], format: schema }, signal);
  return read(jsonIn(final.content));
}
