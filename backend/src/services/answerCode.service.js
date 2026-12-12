'use strict';

const { runQueries } = require('./sqlSandbox.service');
const logger = require('../utils/logger');

/**
 * Runs the SQL an AI answer contains against the course's sample database, so the student sees
 * real results (and the AI gets one chance to fix SQL that fails). Python is not run here: it
 * runs in the student's browser when they press 執行.
 */

const SQL_BLOCK = /```[ \t]*(?:sql|sqlite)[^\n]*\n([\s\S]*?)```/gi;
const MAX_BLOCKS = 3;
/** Rows kept per run in the stored message (the student can run it again for all of them). */
const STORED_ROWS = 20;

/** SQL code blocks of a markdown answer, in order (at most three). */
function extractSqlBlocks(answer) {
  const blocks = [];
  for (const match of String(answer || '').matchAll(SQL_BLOCK)) {
    const code = match[1].trim();
    if (code) blocks.push(code);
    if (blocks.length >= MAX_BLOCKS) break;
  }
  return blocks;
}

/** [{ language, code, ok, columns, rows, rowCount, truncated, changes, error }] or [] when busy. */
async function runSqlBlocks(sandbox, blocks) {
  if (!blocks.length) return [];
  try {
    const runs = await runQueries(sandbox.sqlSetup || '', blocks);
    return runs.map((run, i) => {
      const rows = run.rows || [];
      return {
        language: 'sql',
        code: blocks[i],
        ok: Boolean(run.ok),
        columns: run.columns || [],
        rows: rows.slice(0, STORED_ROWS),
        rowCount: run.rowCount ?? 0,
        truncated: Boolean(run.truncated) || rows.length > STORED_ROWS,
        changes: run.changes ?? null,
        error: run.ok ? null : run.error,
      };
    });
  } catch (error) {
    // Busy or unavailable sandbox: show the answer without results rather than fail it.
    logger.warn('answer_sql_run_skipped', { code: error.code, error: error.message });
    return [];
  }
}

const failures = (runs) => runs.filter((run) => !run.ok).length;

function repairFeedback(runs) {
  const lines = runs
    .filter((run) => !run.ok)
    .map((run) => `SQL：\n${run.code}\n錯誤：${run.error}`);
  return [
    '你上一個回答裡的 SQL 在這門課的範例資料庫執行失敗：',
    ...lines,
    '請只修正 SQL（使用範例資料庫實際有的資料表和欄位），其餘內容不變，用相同的 JSON 格式重新回答。',
  ].join('\n\n');
}

/**
 * generation: from answerGeneration.generateAnswer. regenerate(repair) asks the model again
 * with { previous, feedback }. Returns { generation, codeRuns, repairUsage, repaired } where
 * repairUsage are the tokens of a repair attempt (counted whether or not it was kept).
 */
async function executeAnswerSql({ generation, sandbox, regenerate }) {
  const none = { generation, codeRuns: [], repairUsage: null, repaired: false };
  if (!sandbox?.sqlEnabled || generation.noAnswer) return none;
  const blocks = extractSqlBlocks(generation.answer);
  if (!blocks.length) return none;
  const runs = await runSqlBlocks(sandbox, blocks);
  if (!failures(runs) || !generation.rawText || runs.every((run) => run.ok || /超過|記憶體/.test(run.error || ''))) {
    return { ...none, codeRuns: runs };
  }
  try {
    const repaired = await regenerate({ previous: generation.rawText, feedback: repairFeedback(runs) });
    const repairUsage = repaired.usage || null;
    const repairedBlocks = repaired.noAnswer ? [] : extractSqlBlocks(repaired.answer);
    if (repairedBlocks.length) {
      const repairedRuns = await runSqlBlocks(sandbox, repairedBlocks);
      if (repairedRuns.length && failures(repairedRuns) < failures(runs)) {
        return { generation: repaired, codeRuns: repairedRuns, repairUsage, repaired: true };
      }
    }
    return { generation, codeRuns: runs, repairUsage, repaired: false };
  } catch (error) {
    logger.warn('answer_sql_repair_failed', { code: error.code, error: error.message });
    return { ...none, codeRuns: runs };
  }
}

module.exports = { executeAnswerSql, extractSqlBlocks };
