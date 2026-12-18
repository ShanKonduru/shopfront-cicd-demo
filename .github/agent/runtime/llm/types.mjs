// Provider-neutral contract every LLM adapter implements.
//
//   client.describe()                      -> { provider, model }
//   client.createConversation({ system, tools }) -> conversation
//   conversation.start(userText)           -> Turn
//   conversation.continue(toolResults)     -> Turn
//
//   tools:        [{ name, description, parameters (JSON Schema object) }]
//   toolResults:  [{ id, content (string), isError (bool) }]
//   Turn:         { text, toolCalls: [{ id, name, args }], usage: { inputTokens, outputTokens }, finishReason }
//
// Each adapter keeps the conversation history in its provider's native format, so nothing
// (tool-call ids, reasoning blocks) is lost converting between formats.

export class LlmError extends Error {
  constructor(message, { provider, status, retryable = false, cause } = {}) {
    super(message, { cause });
    this.name = 'LlmError';
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
  }
}

export function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return { __invalid_json: String(raw).slice(0, 500) };
  }
}
