// Provider-neutral agent loop: send the task, execute requested tools, return results, repeat
// until the agent calls submit_diagnosis or a limit is hit. Every tool call is recorded.

export async function runAgentLoop({ llm, system, task, toolbox, toolNames, limits, log = () => {} }) {
  const { tools, state } = toolbox;
  const exposed = toolNames.map((name) => ({ name, description: tools[name].description, parameters: tools[name].parameters }));
  const conversation = llm.createConversation({ system, tools: exposed });
  const transcript = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let toolCalls = 0;
  let nudged = false;

  const account = (turn) => {
    usage.inputTokens += turn.usage.inputTokens;
    usage.outputTokens += turn.usage.outputTokens;
    if (turn.text?.trim()) transcript.push({ type: 'assistant_text', text: turn.text.trim().slice(0, 2000) });
  };
  const result = (status, reason) => ({ status, reason, turns: transcript.filter((t) => t.type === 'tool_call').length, toolCalls, usage, transcript, diagnosis: state.submitted });

  let turn = await conversation.start(task);
  account(turn);
  for (let i = 1; i <= limits.maxTurns; i += 1) {
    if (state.submitted) return result('completed', 'diagnosis submitted');
    if (usage.inputTokens + usage.outputTokens > limits.maxTotalTokens) return result('limit', `token budget exceeded (${limits.maxTotalTokens})`);

    if (turn.toolCalls.length === 0) {
      if (nudged) return result('incomplete', 'agent stopped without calling submit_diagnosis');
      nudged = true;
      turn = await conversation.nudge('You have not finished. Continue the investigation with tools, and end by calling submit_diagnosis exactly once.');
      account(turn);
      continue;
    }

    const results = [];
    for (const call of turn.toolCalls) {
      toolCalls += 1;
      const entry = { type: 'tool_call', name: call.name, args: summarizeArgs(call.args) };
      let content;
      let isError = false;
      try {
        if (!toolNames.includes(call.name)) throw new Error(`tool ${call.name} is not available to this agent`);
        if (toolCalls > limits.maxToolCalls) throw new Error('tool call limit reached: submit your diagnosis now');
        if (call.args?.__invalid_json) throw new Error('arguments were not valid JSON');
        content = String(await tools[call.name].run(call.args ?? {}));
      } catch (err) {
        isError = true;
        content = `ERROR: ${err.message}`;
      }
      entry.ok = !isError;
      entry.result = content.slice(0, 300);
      transcript.push(entry);
      log(`${isError ? '✗' : '✓'} ${call.name} ${JSON.stringify(entry.args).slice(0, 140)}`);
      results.push({ id: call.id, content, isError });
    }
    if (state.submitted) return result('completed', 'diagnosis submitted');
    turn = await conversation.continue(results);
    account(turn);
  }
  return result('limit', `turn limit reached (${limits.maxTurns})`);
}

function summarizeArgs(args = {}) {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && v.length > 160 ? `${v.slice(0, 160)}…` : v]));
}
