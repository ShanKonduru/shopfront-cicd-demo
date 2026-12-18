// Adapter for chat-completions style APIs via the official `openai` SDK:
// Azure OpenAI (AzureOpenAI client), OpenAI, and OpenAI-compatible endpoints (Ollama, Gemini, ...).
import OpenAI, { AzureOpenAI } from 'openai';
import { LlmError, parseToolArgs } from './types.mjs';

export class OpenAICompatibleClient {
  /**
   * @param {object} cfg
   * @param {'azure'|'openai'|'compatible'} cfg.flavor
   * @param {string} cfg.provider   label for logs/audit (azure, openai, ollama, gemini, ...)
   * @param {string} cfg.model      model id, or the Azure deployment name
   * @param {string} [cfg.apiKey]
   * @param {string} [cfg.endpoint] Azure resource endpoint
   * @param {string} [cfg.apiVersion] Azure API version
   * @param {string} [cfg.baseURL]  OpenAI-compatible base URL
   * @param {number} [cfg.temperature]
   * @param {number} [cfg.maxOutputTokens]
   */
  constructor(cfg) {
    this.cfg = cfg;
    if (cfg.flavor === 'azure') {
      this.sdk = new AzureOpenAI({
        endpoint: cfg.endpoint,
        apiKey: cfg.apiKey,
        apiVersion: cfg.apiVersion,
        deployment: cfg.model,
        timeout: 120_000,
        maxRetries: 3,
      });
    } else {
      this.sdk = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL, timeout: 120_000, maxRetries: 3 });
    }
  }

  describe() {
    return { provider: this.cfg.provider, model: this.cfg.model };
  }

  createConversation({ system, tools }) {
    const messages = [{ role: 'system', content: system }];
    const toolDefs = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    const send = async () => {
      let res;
      try {
        res = await this.sdk.chat.completions.create({
          model: this.cfg.model,
          messages,
          tools: toolDefs,
          tool_choice: 'auto',
          ...(this.cfg.temperature !== undefined && { temperature: this.cfg.temperature }),
          ...(this.cfg.maxOutputTokens && { max_tokens: this.cfg.maxOutputTokens }),
        });
      } catch (err) {
        throw new LlmError(`${this.cfg.provider} request failed: ${err.message}`, {
          provider: this.cfg.provider, status: err.status, retryable: err.status === 429 || err.status >= 500, cause: err,
        });
      }
      const choice = res.choices?.[0];
      if (!choice) throw new LlmError(`${this.cfg.provider} returned no choices`, { provider: this.cfg.provider });
      const msg = choice.message;
      messages.push(msg); // keep native assistant message (with tool_calls) in history
      return {
        text: msg.content ?? '',
        toolCalls: (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, args: parseToolArgs(c.function.arguments) })),
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
        finishReason: choice.finish_reason,
      };
    };
    return {
      start: async (userText) => {
        messages.push({ role: 'user', content: userText });
        return send();
      },
      continue: async (toolResults) => {
        for (const r of toolResults) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
        return send();
      },
      nudge: async (text) => {
        messages.push({ role: 'user', content: text });
        return send();
      },
    };
  }
}
