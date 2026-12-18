// Adapter for Claude via the official `@anthropic-ai/sdk` (Messages API, manual tool-use loop).
import Anthropic from '@anthropic-ai/sdk';
import { LlmError } from './types.mjs';

export class AnthropicClient {
  /**
   * @param {object} cfg
   * @param {string} cfg.model            e.g. claude-opus-5-5
   * @param {string} [cfg.apiKey]         falls back to the SDK's default credential resolution
   * @param {string} [cfg.effort]         low | medium | high | xhigh | max
   * @param {number} [cfg.maxOutputTokens]
   */
  constructor(cfg) {
    this.cfg = { maxOutputTokens: 16000, effort: 'high', ...cfg };
    this.sdk = new Anthropic({ ...(cfg.apiKey && { apiKey: cfg.apiKey }), maxRetries: 3 });
  }

  describe() {
    return { provider: 'anthropic', model: this.cfg.model };
  }

  createConversation({ system, tools }) {
    const messages = [];
    const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const send = async () => {
      let res;
      try {
        res = await this.sdk.messages.create({
          model: this.cfg.model,
          max_tokens: this.cfg.maxOutputTokens,
          thinking: { type: 'adaptive' },
          output_config: { effort: this.cfg.effort },
          system,
          tools: toolDefs,
          messages,
        });
      } catch (err) {
        throw new LlmError(`anthropic request failed: ${err.message}`, {
          provider: 'anthropic', status: err.status, retryable: err instanceof Anthropic.RateLimitError, cause: err,
        });
      }
      if (res.stop_reason === 'refusal') {
        throw new LlmError(`anthropic declined the request (${res.stop_details?.category ?? 'no category'})`, { provider: 'anthropic' });
      }
      // Pass the full content back unchanged (keeps thinking blocks valid on the next turn).
      messages.push({ role: 'assistant', content: res.content });
      return {
        text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
        toolCalls: res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input })),
        usage: { inputTokens: res.usage?.input_tokens ?? 0, outputTokens: res.usage?.output_tokens ?? 0 },
        finishReason: res.stop_reason,
      };
    };
    return {
      start: async (userText) => {
        messages.push({ role: 'user', content: userText });
        return send();
      },
      // All tool results for one turn go back in a single user message.
      continue: async (toolResults) => {
        messages.push({
          role: 'user',
          content: toolResults.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.isError && { is_error: true }) })),
        });
        return send();
      },
      nudge: async (text) => {
        messages.push({ role: 'user', content: text });
        return send();
      },
    };
  }
}
