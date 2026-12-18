// Fill the trusted prompt template with run context. usage: node render-prompt.mjs <template> > prompt.txt
import { readFileSync } from 'node:fs';

const e = process.env;
const modeContext = e.MODE === 'pr'
  ? `Pull request #${e.PR_NUMBER} into \`${e.BASE_BRANCH}\`. The failure is most likely introduced by this PR's diff.`
  : `No new pull request: this is a ${e.TRIGGER_EVENT === 'schedule' ? 'scheduled' : 'manually started'} pipeline run on \`${e.HEAD_BRANCH}\`. Look at recent commits for the cause.`;

const values = {
  WORKFLOW: e.WORKFLOW,
  MODE: e.MODE,
  RUN_URL: e.RUN_URL,
  HEAD_SHA: e.HEAD_SHA,
  HEAD_BRANCH: e.HEAD_BRANCH,
  MODE_CONTEXT: modeContext,
};
process.stdout.write(readFileSync(process.argv[2], 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => values[k] ?? ''));
