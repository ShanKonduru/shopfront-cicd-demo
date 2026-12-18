// Agent registry: agents are declared in .github/agent/agents.json (protected configuration).
// Each entry names its prompt, the tools it may use, whether it may edit code, its LLM
// (optional override of the default provider/model) and its limits.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const KNOWN_TOOLS = ['list_files', 'read_file', 'search', 'edit_file', 'run_check', 'git_log', 'git_show', 'git_diff', 'submit_diagnosis'];
const DEFAULT_LIMITS = { maxTurns: 40, maxToolCalls: 80, maxTotalTokens: 800000 };

export function loadRegistry(path) {
  const registry = JSON.parse(readFileSync(path, 'utf8'));
  const base = dirname(path);
  const problems = [];
  for (const [id, agent] of Object.entries(registry.agents ?? {})) {
    if (!agent.prompt || !existsSync(join(base, agent.prompt))) problems.push(`${id}: prompt file missing (${agent.prompt})`);
    const unknown = (agent.tools ?? []).filter((t) => !KNOWN_TOOLS.includes(t));
    if (unknown.length) problems.push(`${id}: unknown tools ${unknown.join(', ')}`);
    if (!(agent.tools ?? []).includes('submit_diagnosis')) problems.push(`${id}: must include submit_diagnosis`);
    if (agent.allowEdits && !(agent.tools ?? []).includes('edit_file')) problems.push(`${id}: allowEdits requires edit_file`);
    if (!agent.allowEdits && (agent.tools ?? []).includes('edit_file')) problems.push(`${id}: edit_file listed but allowEdits is false`);
  }
  if (registry.defaultAgent && !registry.agents?.[registry.defaultAgent]) problems.push(`defaultAgent "${registry.defaultAgent}" is not registered`);
  if (problems.length) throw new Error(`invalid agent registry ${path}:\n  ${problems.join('\n  ')}`);
  return { ...registry, base };
}

export function resolveAgent(registry, id) {
  const agentId = id || registry.defaultAgent;
  const agent = registry.agents[agentId];
  if (!agent) throw new Error(`agent "${agentId}" is not registered. Registered: ${Object.keys(registry.agents).join(', ')}`);
  return {
    id: agentId,
    ...agent,
    promptPath: join(registry.base, agent.prompt),
    limits: { ...DEFAULT_LIMITS, ...(agent.limits ?? {}) },
    llm: agent.llm ?? {},
  };
}

export function listAgents(registry) {
  return Object.entries(registry.agents).map(([id, a]) => ({ id, description: a.description, allowEdits: !!a.allowEdits, llm: a.llm ?? {} }));
}
