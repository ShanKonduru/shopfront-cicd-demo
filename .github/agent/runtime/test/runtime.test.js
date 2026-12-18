import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlmClient, listProviders, registerProvider, resolveProviderName } from '../llm/factory.mjs';
import { loadRegistry, resolveAgent } from '../registry.mjs';
import { createToolbox } from '../tools.mjs';
import { runAgentLoop } from '../agent-loop.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const policy = JSON.parse(readFileSync(join(here, '..', '..', 'policy.json'), 'utf8'));

function sandboxRepo() {
  const root = mkdtempSync(join(tmpdir(), 'agent-rt-'));
  for (const d of ['backend/src', 'tests/unit', 'gates', '.github', 'triage']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'backend/src/tax.js'), 'export const rate = () => Math.floor(1.5);\n');
  writeFileSync(join(root, 'tests/unit/tax.test.js'), 'expect 2\n');
  writeFileSync(join(root, 'gates/policy.json'), '{"min":80}\n');
  writeFileSync(join(root, '.env'), 'SECRET=1\n');
  writeFileSync(join(root, 'triage/context.json'), '{"failedGates":["unit"]}\n');
  return root;
}

const fullDiagnosis = {
  title: 'Fix rounding', classification: 'code_defect', confidence: 'high', failingGates: ['unit'], failingTests: ['t'],
  rootCause: 'floor instead of round', evidence: ['expected 2 got 1'], introducedBy: 'abc123', fixSummary: 'use round',
  localVerification: 'not run', humanActionRequired: false, recommendation: 'review', reportMarkdown: '## Root cause\nfloor',
};

test('factory resolves aliases and reports missing configuration without calling the network', () => {
  assert.equal(resolveProviderName('AZURE'), 'azure');
  assert.equal(resolveProviderName('Claude'), 'anthropic');
  assert.ok(['azure', 'openai', 'anthropic', 'gemini', 'ollama'].every((p) => listProviders().includes(p)));
  assert.throws(() => createLlmClient({}, { DEFAULT_LLM_PROVIDER: 'AZURE' }), /AZURE_API_KEY, AZURE_ENDPOINT, AZURE_API_VERSION/);
  assert.throws(() => createLlmClient({ provider: 'nope' }, {}), /Unknown LLM provider "nope"/);
  const azure = createLlmClient({}, { DEFAULT_LLM_PROVIDER: 'AZURE', AZURE_API_KEY: 'k', AZURE_ENDPOINT: 'https://x.example', AZURE_API_VERSION: 'v', AZURE_DEPLOYMENT: 'gpt-4.1' });
  assert.deepEqual(azure.describe(), { provider: 'azure', model: 'gpt-4.1' });
  const pinned = createLlmClient({ provider: 'anthropic' }, { DEFAULT_LLM_PROVIDER: 'AZURE', ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual(pinned.describe(), { provider: 'anthropic', model: 'claude-opus-5-5' });
});

test('registry loads, validates and resolves agents', () => {
  const registry = loadRegistry(join(here, '..', '..', 'agents.json'));
  const remediation = resolveAgent(registry);
  assert.equal(remediation.id, 'code-remediation');
  assert.equal(remediation.allowEdits, true);
  const readOnly = resolveAgent(registry, 'diagnose-only');
  assert.equal(readOnly.tools.includes('edit_file'), false);
  assert.throws(() => resolveAgent(registry, 'ghost'), /not registered/);
});

test('toolbox confines reads and edits', async () => {
  const root = sandboxRepo();
  const { tools } = createToolbox({ root, policy, allowEdits: true });
  assert.match(tools.read_file.run({ path: 'backend/src/tax.js' }), /Math.floor/);
  assert.throws(() => tools.read_file.run({ path: '../outside.txt' }), /outside repository/);
  assert.throws(() => tools.read_file.run({ path: '.env' }), /not accessible/);
  assert.throws(() => tools.edit_file.run({ path: 'tests/unit/tax.test.js', old_text: 'expect 2', new_text: 'expect 1' }), /protected path/);
  assert.throws(() => tools.edit_file.run({ path: 'gates/policy.json', old_text: '80', new_text: '10' }), /protected path/);
  assert.equal(tools.edit_file.run({ path: 'backend/src/tax.js', old_text: 'Math.floor', new_text: 'Math.round' }), 'edited backend/src/tax.js');
  assert.match(readFileSync(join(root, 'backend/src/tax.js'), 'utf8'), /Math.round/);
  assert.doesNotMatch(tools.list_files.run({ dir: '.', depth: 1 }), /\.env/);
});

test('read-only agents cannot edit even allowlisted paths', () => {
  const root = sandboxRepo();
  const { tools } = createToolbox({ root, policy, allowEdits: false });
  assert.throws(() => tools.edit_file.run({ path: 'backend/src/tax.js', old_text: 'Math.floor', new_text: 'Math.round' }), /read-only/);
});

// Scripted fake provider: proves the loop and the factory extension point work end to end.
function scriptedClient(script) {
  return {
    describe: () => ({ provider: 'fake', model: 'scripted' }),
    createConversation: () => {
      let i = 0;
      const next = async () => ({ text: '', toolCalls: script[i++] ?? [], usage: { inputTokens: 10, outputTokens: 5 }, finishReason: 'stop' });
      return { start: next, continue: next, nudge: next };
    },
  };
}

test('agent loop executes tools, records the transcript and stops at submit_diagnosis', async () => {
  registerProvider('fake', () => scriptedClient([
    [{ id: '1', name: 'read_file', args: { path: 'triage/context.json' } }],
    [{ id: '2', name: 'edit_file', args: { path: 'tests/unit/tax.test.js', old_text: 'expect 2', new_text: 'expect 1' } }],
    [{ id: '3', name: 'edit_file', args: { path: 'backend/src/tax.js', old_text: 'Math.floor', new_text: 'Math.round' } }],
    [{ id: '4', name: 'submit_diagnosis', args: fullDiagnosis }],
  ]));
  const root = sandboxRepo();
  const llm = createLlmClient({ provider: 'fake' }, {});
  const toolbox = createToolbox({ root, policy, allowEdits: true });
  const out = await runAgentLoop({ llm, system: 's', task: 't', toolbox, toolNames: Object.keys(toolbox.tools), limits: { maxTurns: 10, maxToolCalls: 10, maxTotalTokens: 1e6 } });
  assert.equal(out.status, 'completed');
  assert.equal(out.transcript.filter((t) => t.type === 'tool_call' && !t.ok).length, 1, 'the protected edit was refused');
  const written = JSON.parse(readFileSync(join(root, 'triage/diagnosis.json'), 'utf8'));
  assert.deepEqual(written.filesChanged, ['backend/src/tax.js']);
  assert.match(readFileSync(join(root, 'triage/diagnosis.md'), 'utf8'), /Root cause/);
});

test('agent loop gives up cleanly when the model never submits', async () => {
  const toolbox = createToolbox({ root: sandboxRepo(), policy, allowEdits: false });
  const out = await runAgentLoop({ llm: scriptedClient([]), system: 's', task: 't', toolbox, toolNames: ['read_file', 'submit_diagnosis'], limits: { maxTurns: 5, maxToolCalls: 5, maxTotalTokens: 1e6 } });
  assert.equal(out.status, 'incomplete');
  assert.equal(out.diagnosis, null);
});

test('agent loop stops a model that keeps re-running checks and makes it submit', async () => {
  const root = sandboxRepo();
  const toolbox = createToolbox({ root, policy, allowEdits: true });
  let ran = 0;
  toolbox.tools.run_check.run = async ({ check }) => { ran += 1; return `check ${check}: exit 0 (PASS)`; };
  const loopForever = Array.from({ length: 12 }, (_, k) => [{ id: `c${k}`, name: 'run_check', args: { check: k % 2 ? 'unit' : 'smoke' } }]);
  // After the wrap-up refusal the scripted model submits, as a real model is told to.
  const script = [[{ id: 'e', name: 'edit_file', args: { path: 'backend/src/tax.js', old_text: 'Math.floor', new_text: 'Math.round' } }], ...loopForever.slice(0, 5), [{ id: 's', name: 'submit_diagnosis', args: fullDiagnosis }]];
  const out = await runAgentLoop({ llm: scriptedClient(script), system: 's', task: 't', toolbox, toolNames: Object.keys(toolbox.tools), limits: { maxTurns: 30, maxToolCalls: 40, maxTotalTokens: 1e6 } });
  assert.equal(out.status, 'completed');
  assert.equal(ran, 2, 'each check ran once; repeats returned the earlier result');
  assert.ok(out.transcript.some((t) => t.type === 'wrap_up'), 'wrap-up was triggered');
  assert.ok(out.transcript.some((t) => t.type === 'tool_call' && !t.ok && t.result.startsWith('ERROR: WRAP-UP')), 'further checks were refused');
});

test('agent loop enters wrap-up near the token budget', async () => {
  const toolbox = createToolbox({ root: sandboxRepo(), policy, allowEdits: false });
  const heavy = { describe: () => ({ provider: 'fake', model: 'heavy' }), createConversation: () => {
    let i = 0;
    const read = (id) => [{ id, name: 'read_file', args: { path: 'triage/context.json' } }];
    const script = [read('1'), read('2'), read('3'), [{ id: '4', name: 'submit_diagnosis', args: { ...fullDiagnosis, classification: 'unknown', humanActionRequired: true } }]];
    const next = async () => ({ text: '', toolCalls: script[i++] ?? [], usage: { inputTokens: 250, outputTokens: 0 }, finishReason: 'stop' });
    return { start: next, continue: next, nudge: next };
  } };
  const out = await runAgentLoop({ llm: heavy, system: 's', task: 't', toolbox, toolNames: ['read_file', 'submit_diagnosis'], limits: { maxTurns: 10, maxToolCalls: 10, maxTotalTokens: 1000 } });
  assert.equal(out.status, 'completed');
  assert.match(out.transcript.find((t) => t.type === 'wrap_up').reason, /token budget/);
  assert.equal(out.transcript.filter((t) => t.type === 'tool_call' && !t.ok).length, 1, 'the read after wrap-up was refused');
});
