#!/usr/bin/env node
// Run a registered agent against the current repository checkout.
//
// usage: node run-agent.mjs [--agent <id>] [--repo .] [--env-file .env] [--result agent-result.json]
//        node run-agent.mjs --list
// Trigger context comes from env: WORKFLOW, MODE, RUN_URL, HEAD_SHA, HEAD_BRANCH, BASE_BRANCH, PR_NUMBER, TRIGGER_EVENT
// LLM selection: registry entry llm.provider/model > AGENT_LLM_PROVIDER/AGENT_MODEL > DEFAULT_LLM_PROVIDER > azure
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadEnvFile } from './env.mjs';
import { createLlmClient } from './llm/factory.mjs';
import { listAgents, loadRegistry, resolveAgent } from './registry.mjs';
import { createToolbox } from './tools.mjs';
import { runAgentLoop } from './agent-loop.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    agent: { type: 'string' },
    repo: { type: 'string', default: '.' },
    registry: { type: 'string', default: join(here, '..', 'agents.json') },
    policy: { type: 'string', default: join(here, '..', 'policy.json') },
    'env-file': { type: 'string' },
    result: { type: 'string', default: 'agent-result.json' },
    list: { type: 'boolean', default: false },
  },
});

const loadedKeys = loadEnvFile(args['env-file']);
const registry = loadRegistry(args.registry);
if (args.list) {
  console.table(listAgents(registry).map((a) => ({ ...a, llm: JSON.stringify(a.llm) })));
  process.exit(0);
}

const env = process.env;
const agent = resolveAgent(registry, args.agent || env.AGENT_ID);
const policy = JSON.parse(readFileSync(args.policy, 'utf8'));

const modeContext = env.MODE === 'pr'
  ? `Pull request #${env.PR_NUMBER} into \`${env.BASE_BRANCH}\`. The failure is most likely introduced by this PR's diff.`
  : `No new pull request: this is a ${env.TRIGGER_EVENT === 'schedule' ? 'scheduled' : 'manually started'} pipeline run on \`${env.HEAD_BRANCH}\`. Look at recent commits for the cause.`;
const vars = {
  WORKFLOW: env.WORKFLOW ?? 'unknown', MODE: env.MODE ?? 'pipeline', RUN_URL: env.RUN_URL ?? 'n/a',
  HEAD_SHA: env.HEAD_SHA ?? 'HEAD', HEAD_BRANCH: env.HEAD_BRANCH ?? 'unknown', MODE_CONTEXT: modeContext,
  ALLOWED_PATHS: policy.allowedPaths.join(', '),
};
const system = readFileSync(agent.promptPath, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');

const record = {
  agent: agent.id, allowEdits: !!agent.allowEdits, startedAt: new Date().toISOString(),
  envFileKeysLoaded: loadedKeys.length, // count only; never names or values
};
let exitCode = 1;
try {
  const llm = createLlmClient(agent.llm);
  Object.assign(record, llm.describe());
  console.log(`agent=${agent.id} provider=${record.provider} model=${record.model} edits=${record.allowEdits ? 'allowed' : 'read-only'}`);
  const toolbox = createToolbox({ root: resolve(args.repo), policy, allowEdits: !!agent.allowEdits });
  const outcome = await runAgentLoop({
    llm, system, toolbox, toolNames: agent.tools, limits: agent.limits,
    task: 'A pipeline run failed. Start by reading triage/context.json, then follow your instructions. End by calling submit_diagnosis.',
    log: (line) => console.log(`  ${line}`),
  });
  Object.assign(record, outcome);
  exitCode = outcome.status === 'completed' ? 0 : 1;
  console.log(`result: ${outcome.status} (${outcome.reason}); tool calls=${outcome.toolCalls}; tokens in=${outcome.usage.inputTokens} out=${outcome.usage.outputTokens}`);
} catch (err) {
  Object.assign(record, { status: 'error', reason: err.message });
  console.error(`agent error: ${err.message}`);
}
record.finishedAt = new Date().toISOString();
writeFileSync(args.result, `${JSON.stringify(record, null, 2)}\n`);
process.exit(exitCode);
