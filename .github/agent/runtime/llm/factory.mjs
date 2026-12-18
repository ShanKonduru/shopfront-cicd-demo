// LLM factory: one place that turns a provider name + environment into a client.
// Built-in providers: azure (default), openai, anthropic, gemini, ollama.
// Add another with registerProvider(name, (options, env) => client) — the client must
// implement the contract in ./types.mjs.
import { OpenAICompatibleClient } from './openai-compatible.mjs';
import { AnthropicClient } from './anthropic.mjs';

const ALIASES = {
  azure: 'azure', 'azure-openai': 'azure', azureopenai: 'azure',
  openai: 'openai',
  anthropic: 'anthropic', claude: 'anthropic',
  gemini: 'gemini', google: 'gemini',
  ollama: 'ollama',
};

const num = (v) => (v === undefined || v === '' ? undefined : Number(v));

function required(env, provider, names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) {
    throw new Error(`LLM provider "${provider}" is missing configuration: ${missing.join(', ')}`);
  }
}

const providers = new Map([
  ['azure', (opts, env) => {
    required(env, 'azure', ['AZURE_API_KEY', 'AZURE_ENDPOINT', 'AZURE_API_VERSION']);
    const model = opts.model || env.AZURE_DEPLOYMENT;
    if (!model) throw new Error('LLM provider "azure" is missing configuration: AZURE_DEPLOYMENT');
    return new OpenAICompatibleClient({
      flavor: 'azure', provider: 'azure', model,
      apiKey: env.AZURE_API_KEY, endpoint: env.AZURE_ENDPOINT, apiVersion: env.AZURE_API_VERSION,
      temperature: opts.temperature ?? num(env.AZURE_OPENAI_TEMPERATURE),
      maxOutputTokens: opts.maxOutputTokens,
    });
  }],
  ['openai', (opts, env) => {
    required(env, 'openai', ['OPENAI_API_KEY']);
    return new OpenAICompatibleClient({
      flavor: 'openai', provider: 'openai', model: opts.model || env.OPENAI_MODEL || 'gpt-4.1',
      apiKey: env.OPENAI_API_KEY, baseURL: env.OPENAI_BASE_URL || undefined,
      temperature: opts.temperature ?? num(env.OPENAI_TEMPERATURE), maxOutputTokens: opts.maxOutputTokens,
    });
  }],
  ['gemini', (opts, env) => {
    required(env, 'gemini', ['GEMINI_API_KEY']);
    return new OpenAICompatibleClient({
      flavor: 'compatible', provider: 'gemini', model: opts.model || env.GEMINI_MODEL || 'gemini-2.5-pro',
      apiKey: env.GEMINI_API_KEY, baseURL: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',
      temperature: opts.temperature ?? num(env.GEMINI_TEMPERATURE), maxOutputTokens: opts.maxOutputTokens,
    });
  }],
  ['ollama', (opts, env) => new OpenAICompatibleClient({
    flavor: 'compatible', provider: 'ollama', model: opts.model || env.OLLAMA_MODEL || 'qwen2.5-coder',
    apiKey: 'ollama', baseURL: env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
    temperature: opts.temperature ?? num(env.OLLAMA_TEMPERATURE), maxOutputTokens: opts.maxOutputTokens,
  })],
  ['anthropic', (opts, env) => new AnthropicClient({
    model: opts.model || env.ANTHROPIC_MODEL || 'claude-opus-5-5',
    apiKey: env.ANTHROPIC_API_KEY, effort: opts.effort || env.ANTHROPIC_EFFORT || 'high',
    maxOutputTokens: opts.maxOutputTokens,
  })],
]);

export function registerProvider(name, create) {
  providers.set(name.toLowerCase(), create);
  ALIASES[name.toLowerCase()] = name.toLowerCase();
}

export function listProviders() {
  return [...providers.keys()];
}

export function resolveProviderName(name) {
  const key = String(name || 'azure').trim().toLowerCase();
  return ALIASES[key] ?? key;
}

/**
 * Create an LLM client.
 * Precedence for the provider: options.provider (e.g. from the agent registry)
 *   > AGENT_LLM_PROVIDER > DEFAULT_LLM_PROVIDER > "azure".
 * Precedence for the model: options.model > AGENT_MODEL > the provider's own variable/default.
 */
export function createLlmClient(options = {}, env = process.env) {
  const provider = resolveProviderName(options.provider || env.AGENT_LLM_PROVIDER || env.DEFAULT_LLM_PROVIDER || 'azure');
  const create = providers.get(provider);
  if (!create) throw new Error(`Unknown LLM provider "${provider}". Available: ${listProviders().join(', ')}`);
  return create({ ...options, model: options.model || env.AGENT_MODEL || undefined }, env);
}
