/**
 * The language model the AI fill talks to: a local one, run by Ollama on this computer (http://localhost:11434), so
 * the table's contents go to no AI company. The browser calls it directly; Ollama must allow this site's origin
 * (OLLAMA_ORIGINS), see ollamaSetupHelp.
 */
import { Ollama, type Message, type Tool } from 'ollama/browser';
import logger from '../../utils/logger';

export type ChatMessage = Message;
export type ToolSpec = Tool;
export type ToolCallRequest = { name: string; arguments: Record<string, unknown> };
export type ChatReply = { content: string; toolCalls: ToolCallRequest[]; message: ChatMessage };
export type ChatRequest = {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** A JSON schema the answer must follow (Ollama's structured outputs). */
  format?: object;
};
/** A model to talk to: one answer per call. */
export type ChatModel = { name: string; chat: (request: ChatRequest, signal: AbortSignal) => Promise<ChatReply> };

/** Room for the question, a few search results and pages read (each cut to ~6,000 characters) in 8 GB. */
const CONTEXT_TOKENS = 8192;

/** A client whose requests stop when `signal` does (the library's own abort covers only streamed answers). */
const clientFor = (endpoint: string, signal?: AbortSignal) => new Ollama({
  host: endpoint,
  fetch: (input, init) => fetch(input, { ...init, signal }),
});

const toolCallsOf = (message: Message): ToolCallRequest[] => (message.tool_calls ?? [])
  .map((call) => ({ name: call.function.name, arguments: (call.function.arguments ?? {}) as Record<string, unknown> }));

/** `think`: let a model that can reason before answering do so (better, slower); undefined for one that cannot. */
export function ollamaChatModel(endpoint: string, model: string, think: boolean | undefined): ChatModel {
  return {
    name: model,
    chat: async ({ messages, tools, format }, signal) => {
      const started = performance.now();
      const response = await clientFor(endpoint, signal).chat({
        model, messages, tools, format, think, stream: false, options: { num_ctx: CONTEXT_TOKENS },
      });
      const toolCalls = toolCallsOf(response.message);
      logger.info({
        model, ms: Math.round(performance.now() - started), toolCalls: toolCalls.map((call) => call.name),
        promptTokens: response.prompt_eval_count, answerTokens: response.eval_count,
      }, 'ai fill: the model answered');
      return { content: response.message.content ?? '', toolCalls, message: response.message };
    },
  };
}

export type InstalledModel = { name: string; sizeBytes: number };
export type OllamaStatus = { ok: true; models: InstalledModel[] } | { ok: false; reason: string };

/** Whether Ollama answers at `endpoint`, and the models it has. */
export async function ollamaStatus(endpoint: string, signal?: AbortSignal): Promise<OllamaStatus> {
  const started = performance.now();
  try {
    const { models } = await clientFor(endpoint, signal).list();
    logger.info({ endpoint, models: models.length, ms: Math.round(performance.now() - started) }, 'ai fill: Ollama answers');
    return { ok: true, models: models.map((model) => ({ name: model.name, sizeBytes: model.size })) };
  } catch (error) {
    logger.warn({ endpoint, error: String(error), ms: Math.round(performance.now() - started) }, 'ai fill: Ollama does not answer');
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** What a model can do ("tools", "thinking", …); empty when Ollama does not say. */
export async function modelCapabilities(endpoint: string, model: string): Promise<string[]> {
  try {
    return (await clientFor(endpoint).show({ model })).capabilities ?? [];
  } catch (error) {
    logger.warn({ endpoint, model, error: String(error) }, 'ai fill: could not read what the model can do');
    return [];
  }
}

/** How to let this site use Ollama: it answers only pages it allows (OLLAMA_ORIGINS). */
export function ollamaSetupHelp(origin: string): string[] {
  return [
    'Start Ollama (ollama.com) on this computer.',
    `Let this site use it: set the environment variable OLLAMA_ORIGINS to ${origin} (on Windows: setx OLLAMA_ORIGINS "${origin}"), then quit Ollama and start it again.`,
    'The browser may ask to let this site reach devices on your local network: allow it.',
  ];
}
