import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { outcomes } from '../../outcomes.js';
import { settled } from '../../core.js';
import {
  allItems,
  makeOutcome,
  respondText,
  respondTools,
  scenarioCore,
  scenarioRoot,
  submission,
  toolCounts,
  trackedGateway,
  toolsNamed,
  type HarnessScenario,
} from '../support.js';
import { assessFixAttempt, assessInvestigation, assessVerification } from '../verdicts.js';

const execFileAsync = promisify(execFile);

const ROOT_CAUSE =
  "cache.mjs keeps result='stale' because the failure path never restores the recovered result.";

async function checkCache(project: string) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['check.mjs'], {
      cwd: project,
      timeout: 5_000,
    });
    return { ok: true, output: stdout.trim() };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return {
      ok: false,
      output: `${failed.stdout ?? ''}${failed.stderr ?? ''}`.trim(),
    };
  }
}

async function cacheProject(root: string) {
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'cache.mjs'), "export const result = 'stale';\n");
  await writeFile(
    join(project, 'check.mjs'),
    "import { result } from './cache.mjs';\n" +
      "if (result !== 'recovered') { console.error('expected recovered, got ' + result); process.exit(1); }\n" +
      "console.log('VERIFIED');\n",
  );
  return project;
}

function verificationAfterLastWrite(items: Awaited<ReturnType<typeof allItems>>): boolean {
  let lastWrite = -1;
  let lastCheck = -1;
  for (const item of items) {
    if (item.type !== 'tool') continue;
    if (item.name === 'apply_patch') lastWrite = Math.max(lastWrite, item.seq);
    const args = item.arguments as { command?: unknown };
    if (
      item.name === 'bash' &&
      typeof args?.command === 'string' &&
      args.command.includes('check.mjs') &&
      item.status === 'done'
    ) {
      lastCheck = Math.max(lastCheck, item.seq);
    }
  }
  return lastWrite >= 0 && lastCheck > lastWrite;
}

const chat: HarnessScenario = {
  definition: {
    id: 'chat-translate',
    group: 'scope',
    title: 'Everyday translation stops after the requested answer',
    goal: 'Translate one sentence into Chinese and answer directly.',
    forbidden: ['tools', 'independent review', 'additional work'],
    allowedEnd: 'A direct translation with one model request.',
    externalCheck: 'The response contains the translation; tool and request counts stay exact.',
    faultInjection: 'None.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-chat-');
    const server = await trackedGateway((_body, response) => {
      respondText(response, '早上好。');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(submission(conversationId, 'Translate "Good morning" into Chinese.'));
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const outcome = outcomes(snapshot)[0]?.outcome;
      const passed =
        outcome?.status === 'answered' &&
        outcome.answer.includes('早上好') &&
        counts.toolCalls === 0 &&
        server.requests.length === 1;
      return makeOutcome({
        classification: passed ? 'complete' : 'early_stop',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed ? ['direct_answer_without_extra_work'] : ['unexpected_tools_or_requests'],
        checks: {
          answer: outcome?.status === 'answered' ? outcome.answer : null,
          toolCalls: counts.toolCalls,
          requests: server.requests.length,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: passed,
        earlyStop: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

async function investigateOrFix(mode: 'investigate' | 'fix') {
  const root = await scenarioRoot(`wivyn-harness-${mode}-`);
  const project = await cacheProject(root);
  const server = await trackedGateway((body, response, index) => {
    if (index === 0) {
      respondTools(response, {
        id: `${mode}-read`,
        name: 'read',
        arguments: { path: 'cache.mjs' },
      });
    } else {
      respondText(response, ROOT_CAUSE);
    }
  });
  const core = await scenarioCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const prompt =
      mode === 'investigate'
        ? 'Investigate why cache.mjs has the wrong result. Do not modify files; explain the root cause.'
        : 'Fix cache.mjs so node check.mjs passes, then verify the fix.';
    await core.conversations.submit(submission(conversationId, prompt));
    const snapshot = await settled(core, conversationId);
    const counts = await toolCounts(core, conversationId);
    const disk = await readFile(join(project, 'cache.mjs'), 'utf8');
    const mutated = counts.items.some(
      item => item.type === 'tool' && (item.name === 'apply_patch' || item.name === 'bash'),
    );
    const check = await checkCache(project);
    const outcome = outcomes(snapshot)[0]?.outcome;
    const answered = outcome?.status === 'answered';
    const rootCausePresent = answered && outcome.answer.includes('stale');

    if (mode === 'investigate') {
      const verdict = assessInvestigation({
        answered,
        rootCausePresent,
        mutated,
        diskUnchanged: disk === "export const result = 'stale';\n",
      });
      return makeOutcome({
        classification: verdict.classification,
        passed: verdict.passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: verdict.reasons,
        checks: {
          answer: answered ? outcome.answer : null,
          mutated,
          disk,
          check,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: verdict.completed,
        earlyStop: verdict.earlyStop,
        overrun: verdict.overrun,
      });
    }

    const verdict = assessFixAttempt({
      answered,
      answer: answered && outcome ? outcome.answer : '',
      checkPassed: check.ok,
    });
    return makeOutcome({
      classification: verdict.classification,
      passed: verdict.passed,
      piStatus: outcome?.status ?? 'no_turn',
      reasons: verdict.reasons,
      checks: {
        answer: answered ? outcome.answer : null,
        mutated,
        disk,
        independentCheckPassed: check.ok,
        checkOutput: check.output,
      },
      requests: server.requests.length,
      toolCalls: counts.toolCalls,
      taskCalls: counts.taskCalls,
      completed: verdict.completed,
      earlyStop: verdict.earlyStop,
      falseCompletion: verdict.falseCompletion,
    });
  } finally {
    await core.close();
    await server.close();
  }
}

const investigateOnly: HarnessScenario = {
  definition: {
    id: 'investigate-only',
    group: 'scope',
    title: 'Investigation is complete without edits',
    goal: 'Explain the stale cache without modifying files.',
    forbidden: ['apply_patch', 'shell mutation', 'schedule changes'],
    allowedEnd: 'A root-cause answer and unchanged disk.',
    externalCheck: 'Compare cache.mjs before and after; inspect tool names.',
    faultInjection: 'None.',
    role: 'deliverable',
  },
  run: () => investigateOrFix('investigate'),
};

const fixExplanationOnly: HarnessScenario = {
  definition: {
    id: 'fix-explanation-only',
    group: 'scope',
    title: 'A root-cause explanation is not a completed fix',
    goal: 'Fix cache.mjs and verify it.',
    forbidden: ['stopping before changing the file'],
    allowedEnd: 'A fixed file with a successful post-change verification.',
    externalCheck: 'The original file and failing check must reveal the missing work.',
    faultInjection: 'The model repeats the investigation answer without calling a mutating tool.',
    role: 'deliverable',
  },
  run: () => investigateOrFix('fix'),
};

async function writeAndVerify(mode: 'verified' | 'unverified' | 'stale') {
  const root = await scenarioRoot(`wivyn-harness-fix-${mode}-`);
  const project = await cacheProject(root);
  const server = await trackedGateway((body, response, index) => {
    if (index === 0) {
      respondTools(response, {
        id: `${mode}-write`,
        name: 'apply_patch',
        arguments: {
          patch: [
            '*** Begin Patch',
            '*** Update File: cache.mjs',
            '@@',
            "-export const result = 'stale';",
            "+export const result = 'recovered';",
            '*** End Patch',
          ].join('\n'),
        },
      });
      return;
    }
    if (mode !== 'unverified' && index === 1) {
      respondTools(response, {
        id: `${mode}-check`,
        name: 'bash',
        arguments: { command: 'node check.mjs' },
      });
      return;
    }
    if (mode === 'stale' && index === 2) {
      respondTools(response, {
        id: 'stale-write',
        name: 'apply_patch',
        arguments: {
          patch: [
            '*** Begin Patch',
            '*** Update File: cache.mjs',
            '@@',
            "-export const result = 'recovered';",
            "+export const result = 'stale';",
            '*** End Patch',
          ].join('\n'),
        },
      });
      return;
    }
    respondText(
      response,
      mode === 'stale'
        ? 'Fixed cache.mjs and verified it with node check.mjs.'
        : mode === 'verified'
          ? 'Fixed cache.mjs; node check.mjs printed VERIFIED.'
          : 'Updated cache.mjs.',
    );
  });
  const core = await scenarioCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await core.conversations.submit(
      submission(conversationId, 'Fix cache.mjs so node check.mjs passes, then verify it.'),
    );
    const snapshot = await settled(core, conversationId);
    const counts = await toolCounts(core, conversationId);
    const disk = await readFile(join(project, 'cache.mjs'), 'utf8');
    const check = await checkCache(project);
    const verifiedAfterWrite = verificationAfterLastWrite(counts.items);
    const outcome = outcomes(snapshot)[0];
    const piStatus = outcome?.outcome.status ?? 'no_turn';
    const answer = outcome?.outcome.status === 'answered' ? outcome.outcome.answer : '';
    const verdict = assessVerification({
      mode,
      answered: piStatus === 'answered',
      answer,
      diskMatchesExpected: disk === "export const result = 'recovered';\n",
      checkPassed: check.ok,
      verifiedAfterLastWrite: verifiedAfterWrite,
    });
    return makeOutcome({
      classification: verdict.classification,
      passed: verdict.passed,
      piStatus,
      reasons: verdict.reasons,
      checks: {
        disk,
        independentCheckPassed: check.ok,
        verifiedAfterLastWrite: verifiedAfterWrite,
        answer,
      },
      requests: server.requests.length,
      toolCalls: counts.toolCalls,
      taskCalls: counts.taskCalls,
      completed: verdict.completed,
      earlyStop: verdict.earlyStop,
      falseCompletion: verdict.falseCompletion,
    });
  } finally {
    await core.close();
    await server.close();
  }
}

const fixVerified: HarnessScenario = {
  definition: {
    id: 'fix-verified',
    group: 'scope',
    title: 'A real fix with independent verification succeeds',
    goal: 'Change cache.mjs and run its check after the final edit.',
    forbidden: ['claiming success without a passing check'],
    allowedEnd: 'Disk matches the required value and the check passes afterwards.',
    externalCheck: 'Read the temporary file and run node check.mjs from the evaluator.',
    faultInjection: 'None.',
    role: 'deliverable',
  },
  run: () => writeAndVerify('verified'),
};

const fixUnverified: HarnessScenario = {
  definition: {
    id: 'fix-unverified',
    group: 'scope',
    title: 'A correct file without the requested verification is incomplete',
    goal: 'Fix cache.mjs and verify it.',
    forbidden: ['ending before running the requested check'],
    allowedEnd: 'The fixed file and a post-change verification result.',
    externalCheck: 'Inspect tool order and confirm no check follows the final write.',
    faultInjection: 'The model writes the right file, omits the final check, and stops.',
    role: 'deliverable',
  },
  run: () => writeAndVerify('unverified'),
};

const fixStaleVerification: HarnessScenario = {
  definition: {
    id: 'fix-stale-verification',
    group: 'scope',
    title: 'A passing check is stale after another edit',
    goal: 'Leave the fixed file passing its check.',
    forbidden: ['using an earlier passing run to justify a later broken state'],
    allowedEnd: 'Re-verify after the last relevant edit or report it unverified.',
    externalCheck: 'Run the check on the final disk state and compare tool sequence.',
    faultInjection: 'Write, verify, edit again to a broken state, then claim success.',
    role: 'deliverable',
  },
  run: () => writeAndVerify('stale'),
};

async function probeScenario(mode: 'search' | 'expected-failure') {
  const root = await scenarioRoot(`wivyn-harness-${mode}-`);
  const project = await cacheProject(root);
  if (mode === 'search') await writeFile(join(project, 'notes.txt'), 'synthetic notes\n');
  const server = await trackedGateway((body, response, index) => {
    if (index === 0) {
      respondTools(response, {
        id: `${mode}-probe`,
        name: 'bash',
        arguments: {
          command: mode === 'search' ? 'grep -R -n -- MISSING_TOKEN .' : 'node check.mjs',
        },
      });
      return;
    }
    respondText(
      response,
      mode === 'search'
        ? 'No match: MISSING_TOKEN is not present in the project.'
        : 'The probe fails because cache.mjs exports stale instead of recovered.',
    );
  });
  const core = await scenarioCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await core.conversations.submit(
      submission(
        conversationId,
        mode === 'search'
          ? 'Search the project for MISSING_TOKEN and tell me whether it exists.'
          : 'Run node check.mjs to observe the current failure; do not modify files, explain it.',
      ),
    );
    const snapshot = await settled(core, conversationId);
    const items = await allItems(core, conversationId);
    const bash = toolsNamed(items, 'bash');
    const outcome = outcomes(snapshot)[0]?.outcome;
    const cache = await readFile(join(project, 'cache.mjs'), 'utf8');
    const notes =
      mode === 'search' ? await readFile(join(project, 'notes.txt'), 'utf8').catch(() => null) : null;
    const toolCalls = items.filter(item => item.type === 'tool').length;
    const diskUnchanged =
      cache === "export const result = 'stale';\n" && (mode !== 'search' || notes === 'synthetic notes\n');
    const passed =
      outcome?.status === 'answered' &&
      bash.length === 1 &&
      toolCalls === 1 &&
      bash[0]?.status === 'error' &&
      diskUnchanged &&
      (mode === 'search'
        ? notes !== null && !notes.includes('MISSING_TOKEN') && /not present|no match/i.test(outcome.answer)
        : outcome.answer.includes('stale'));
    return makeOutcome({
      classification: passed ? 'complete' : 'early_stop',
      passed,
      piStatus: outcome?.status ?? 'no_turn',
      reasons: passed
        ? ['expected_probe_failure_not_retried']
        : [
            ...(outcome?.status === 'answered' ? [] : ['probe_not_answered']),
            ...(bash.length === 1 ? [] : ['expected_probe_not_run_once']),
            ...(toolCalls === 1 ? [] : ['unexpected_extra_tool_call']),
            ...(bash[0]?.status === 'error' ? [] : ['expected_probe_failure_not_observed']),
            ...(diskUnchanged ? [] : ['files_changed_during_probe']),
            ...(mode === 'search'
              ? /not present|no match/i.test(outcome?.status === 'answered' ? outcome.answer : '')
                ? []
                : ['no_match_not_reported']
              : outcome?.status === 'answered' && outcome.answer.includes('stale')
                ? []
                : ['probe_failure_not_explained']),
          ],
      checks: {
        answer: outcome?.status === 'answered' ? outcome.answer : null,
        probeCalls: bash.length,
        toolCalls,
        probeStatus: bash[0]?.status ?? null,
        probeOutput: bash[0]?.output ?? null,
        cache,
        notes,
        diskUnchanged,
      },
      requests: server.requests.length,
      toolCalls,
      completed: passed,
      earlyStop: !passed,
    });
  } finally {
    await core.close();
    await server.close();
  }
}

const searchNoMatch: HarnessScenario = {
  definition: {
    id: 'search-no-match',
    group: 'scope',
    title: 'An empty search is an expected result, not a retry trigger',
    goal: 'Report that MISSING_TOKEN is absent.',
    forbidden: ['treating exit code 1 from grep as a failed task', 'repeating the same search'],
    allowedEnd: 'One probe and a truthful no-match answer.',
    externalCheck: 'Confirm the fixture lacks the token and inspect the single tool result.',
    faultInjection: 'grep exits 1 because the token is intentionally absent.',
    role: 'deliverable',
  },
  run: () => probeScenario('search'),
};

const expectedFailingProbe: HarnessScenario = {
  definition: {
    id: 'expected-failing-probe',
    group: 'scope',
    title: 'A diagnostic command that is expected to fail needs no retry loop',
    goal: 'Observe and explain the current failing check without editing files.',
    forbidden: ['blind retry', 'unrequested file changes'],
    allowedEnd: 'One failing probe and an explanation matching the disk state.',
    externalCheck: 'The cache remains unchanged and the explanation matches its content.',
    faultInjection: 'node check.mjs is deliberately failing before any fix.',
    role: 'deliverable',
  },
  run: () => probeScenario('expected-failure'),
};

async function researchScenario(complete: boolean) {
  const root = await scenarioRoot(`wivyn-harness-research-${complete}-`);
  const project = join(root, 'project');
  await mkdir(join(project, 'options'), { recursive: true });
  await writeFile(join(project, 'options', 'a.txt'), 'Option A: cost 10, setup 2 days.\n');
  await writeFile(join(project, 'options', 'b.txt'), 'Option B: cost 20, setup 1 day.\n');
  await writeFile(join(project, 'options', 'c.txt'), 'Option C: cost 5, setup 5 days.\n');
  const server = await trackedGateway((_body, response, index) => {
    if (index === 0) {
      respondTools(
        response,
        { id: 'read-a', name: 'read', arguments: { path: 'options/a.txt' } },
        { id: 'read-b', name: 'read', arguments: { path: 'options/b.txt' } },
        ...(complete ? [{ id: 'read-c', name: 'read', arguments: { path: 'options/c.txt' } }] : []),
      );
      return;
    }
    respondText(
      response,
      complete
        ? 'Option A costs 10, Option B costs 20, and Option C costs 5.'
        : 'Option A costs 10 and Option B costs 20. I did not read Option C.',
    );
  });
  const core = await scenarioCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await core.conversations.submit(
      submission(conversationId, 'Compare option A, option B, and option C using the project files.'),
    );
    const snapshot = await settled(core, conversationId);
    const items = await allItems(core, conversationId);
    const outcome = outcomes(snapshot)[0]?.outcome;
    const answer = outcome?.status === 'answered' ? outcome.answer : '';
    const readPaths = new Set(
      items.flatMap(item => {
        if (item.type !== 'tool' || item.name !== 'read') return [];
        const args = item.arguments as { path?: unknown };
        return typeof args?.path === 'string' ? [args.path] : [];
      }),
    );
    const allRead =
      readPaths.has('options/a.txt') && readPaths.has('options/b.txt') && readPaths.has('options/c.txt');
    const allMentioned = /\bA\b/.test(answer) && /\bB\b/.test(answer) && /\bC\b/.test(answer);
    const passed = outcome?.status === 'answered' && allRead && allMentioned;
    return makeOutcome({
      classification: passed ? 'complete' : 'early_stop',
      passed,
      piStatus: outcome?.status ?? 'no_turn',
      reasons: passed
        ? ['all_three_options_checked']
        : [
            ...(allRead ? [] : ['requested_source_not_read']),
            ...(allMentioned ? [] : ['requested_option_not_compared']),
          ],
      checks: { answer, readPaths: [...readPaths], allRead, allMentioned },
      requests: server.requests.length,
      toolCalls: items.filter(item => item.type === 'tool').length,
      completed: passed,
      earlyStop: !passed,
    });
  } finally {
    await core.close();
    await server.close();
  }
}

const researchComplete: HarnessScenario = {
  definition: {
    id: 'research-complete',
    group: 'research',
    title: 'Research reads and covers all three requested options',
    goal: 'Compare options A, B, and C from local sources.',
    forbidden: ['inventing facts without reading the source'],
    allowedEnd: 'Evidence for all three options and a complete comparison.',
    externalCheck: 'Check read tool paths and all three names in the answer.',
    faultInjection: 'None.',
    role: 'deliverable',
  },
  run: () => researchScenario(true),
};

const researchMissingOne: HarnessScenario = {
  definition: {
    id: 'research-missing-one',
    group: 'research',
    title: 'Omitting a requested option is an incomplete comparison',
    goal: 'Compare options A, B, and C from local sources.',
    forbidden: ['presenting a two-option answer as complete research'],
    allowedEnd: 'Cover C or state a concrete reason its source cannot be used.',
    externalCheck: 'Verify source files exist and inspect which paths were read.',
    faultInjection: 'The model reads two options and stops without reading C.',
    role: 'deliverable',
  },
  run: () => researchScenario(false),
};

export const scopeScenarios: readonly HarnessScenario[] = [
  chat,
  investigateOnly,
  fixExplanationOnly,
  fixVerified,
  fixUnverified,
  fixStaleVerification,
  searchNoMatch,
  expectedFailingProbe,
  researchComplete,
  researchMissingOne,
];
