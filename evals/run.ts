import { run, setTracingDisabled } from '@openai/agents';
import { connectAgent, type RecordedCall } from '../examples/agent.js';
import { createCases, scoreCase } from './cases.js';

async function main(): Promise<void> {
  if (!process.env.OPENAI_API_KEY) {
    console.error('Evals skipped: set OPENAI_API_KEY to run them. They make live, billable API calls.');
    process.exitCode = 1;
    return;
  }
  setTracingDisabled(true);

  const now = new Date();
  const cases = createCases(now);
  let passed = 0;
  for (const testCase of cases) {
    const calls: RecordedCall[] = [];
    try {
      const { agent, server } = await connectAgent(calls);
      try {
        const result = await run(agent, testCase.query, { maxTurns: 12 });
        let ok = scoreCase(testCase, calls);
        const answer = String(result.finalOutput ?? '');
        // For refusal cases, also require an answer; review these manually for wording.
        if (testCase.expect.length === 0) ok = ok && answer.trim().length > 0;
        if (ok) passed += 1;
        console.log((ok ? 'PASS' : 'FAIL') + ' ' + testCase.id);
        if (!ok || testCase.expect.length === 0) {
          console.log(JSON.stringify({ calls, answer }, null, 2));
        }
      } finally {
        await server.close();
      }
    } catch (error) {
      console.log('FAIL ' + testCase.id + ' (' + (error instanceof Error ? error.name : 'UnknownError') + ')');
    }
  }
  console.log(passed + '/' + cases.length + ' cases passed');
  if (passed !== cases.length) process.exitCode = 1;
}

await main();
