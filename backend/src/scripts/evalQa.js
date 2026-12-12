'use strict';

/**
 * Answer-quality report: seeds the demo courses into a throw-away in-memory database, asks
 * every question of src/eval/goldenQuestions.js through the real QA flow and prints the scores.
 * Uses the answer / embedding settings of backend/.env, so with GEMINI_API_KEY it measures the
 * real model (about 50 model calls; add --delay on a free quota).
 *
 *   npm run eval
 *   npm run eval -- --verbose              # every answer
 *   npm run eval -- --only typo,english    # some kinds (or question ids)
 *   npm run eval -- --delay 4000 --json report.json --min-pass 0.8
 */
const fs = require('node:fs');
const { connectDatabase, disconnectDatabase } = require('../config/database');
const models = require('../models');
const { seedDemo, DEMO_ACCOUNTS } = require('./seedDemo');
const { runEval, formatReport, GOLDEN, KIND_LABELS } = require('../eval/runEval');

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : process.argv[index + 1] ?? '';
}

async function main() {
  const only = option('only');
  const wanted = only ? new Set(only.split(',').map((s) => s.trim())) : null;
  const items = wanted ? GOLDEN.filter((item) => wanted.has(item.kind) || wanted.has(item.id)) : GOLDEN;
  const verbose = process.argv.includes('--verbose');

  await connectDatabase('memory');
  try {
    await Promise.all(Object.values(models).map((m) => m.init()));
    await seedDemo();
    const teacher = await models.User.findOne({ email: DEMO_ACCOUNTS.teacher.email }).lean();
    const user = { ...teacher, id: String(teacher._id) };
    const report = await runEval({
      user,
      items,
      delayMs: Number(option('delay')) || 0,
      onResult: ({ item, outcome, verdict, ms }) => {
        process.stdout.write(`${verdict.pass ? '✓' : '✗'} [${KIND_LABELS[item.kind] || item.kind}] ${item.q} (${ms} ms)\n`);
        if (verbose) process.stdout.write(`    ${String(outcome.answer).replace(/\s+/g, ' ').slice(0, 300)}\n    引用：${outcome.cited.join(', ') || '（無）'}\n`);
      },
    });
    process.stdout.write(`\n${formatReport(report)}\n`);
    const jsonPath = option('json');
    if (jsonPath) {
      fs.writeFileSync(jsonPath, JSON.stringify({ mode: report.mode, metrics: report.metrics, results: report.results.map(({ item, outcome, verdict }) => ({ id: item.id, q: item.q, kind: item.kind, expect: item.expect, ...verdict, answer: outcome.answer, cited: outcome.cited })) }, null, 2));
    }
    const minPass = Number(option('min-pass'));
    if (minPass && report.metrics.passRate < minPass) process.exitCode = 1;
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exitCode = 1;
});
