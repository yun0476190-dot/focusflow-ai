'use strict';

const fs = require('fs');
const mongoose = require('mongoose');
const { env } = require('../config/env');
const { databaseReadyState, isMemoryDatabase } = require('../config/database');
const VideoSegment = require('../models/videoSegment.model');
const runtimeState = require('./runtimeState');
const queue = require('./videoProcessingQueue.service');
const sttProcess = require('./sttProcess.service');
const youtubeUpload = require('./youtubeUpload.service');
const shortVoice = require('./shortVoice.service');
const { isMailConfigured } = require('./mailer.service');
const { activeModel } = require('./llmClient.service');
const { currentContract } = require('./embedding.service');
const { monthlyTokenSummary } = require('./askLimits.service');
const lineClient = require('./lineClient.service');
const pkg = require('../../package.json');

/** Public liveness/readiness: no configuration details leak. */
function health() {
  const state = databaseReadyState();
  return {
    status: state === 'connected' ? 'ok' : 'degraded',
    database: state,
    uptimeSec: Math.round(process.uptime()),
    version: pkg.version,
  };
}

async function segmentContractCoverage() {
  const contract = currentContract();
  const [total, compatible] = await Promise.all([
    VideoSegment.estimatedDocumentCount(),
    VideoSegment.countDocuments({ embeddingProvider: contract.provider, embeddingModel: contract.model, embeddingDimension: contract.dimension }),
  ]);
  return { total, compatible, incompatible: Math.max(0, total - compatible) };
}

/** Admin system status (FR admin console): every integration with a configured/healthy flag. */
async function systemStatus() {
  const state = databaseReadyState();
  const { provider, model } = activeModel();
  const contract = currentContract();
  let segments = null;
  let tokens = null;
  if (state === 'connected') {
    [segments, tokens] = await Promise.all([segmentContractCoverage().catch(() => null), monthlyTokenSummary().catch(() => null)]);
  }
  const warnings = [];
  if (isMemoryDatabase()) warnings.push('使用記憶體資料庫（MONGODB_URI=memory），重啟後資料會消失');
  if (contract.provider === 'mock') warnings.push('EMBEDDING_PROVIDER=mock：檢索使用本機雜湊向量，僅供開發展示');
  if (provider === 'template') warnings.push('ANSWER_PROVIDER=template：回答為擷取式，未使用語言模型');
  if (!env.stt.processingWebhookSecret) warnings.push('PROCESSING_WEBHOOK_SECRET 未設定，AI Pipeline webhook 會被拒絕（將以結束碼收尾）');
  if (segments && segments.incompatible > 0) warnings.push(`${segments.incompatible} 個片段的向量與目前設定不相容，需重新處理影片`);
  const python = sttProcess.pythonEnvironmentStatus();
  if (python.pythonFound === false || !python.scriptFound) warnings.push('找不到 AI Pipeline 的 Python 環境或腳本，影片無法轉錄');
  return {
    generatedAt: new Date().toISOString(),
    version: pkg.version,
    nodeVersion: process.version,
    environment: env.nodeEnv,
    uptimeSec: Math.round(process.uptime()),
    startedAt: runtimeState.get().startedAt,
    database: {
      state,
      memory: isMemoryDatabase(),
      name: mongoose.connection?.name || env.mongodbDbName,
    },
    retrieval: {
      vectorSearchMode: env.qa.vectorSearchMode,
      atlasIndexConfigured: Boolean(env.qa.atlasVectorIndexName),
      hierarchical: env.qa.hierarchicalRetrievalEnabled,
      topK: env.qa.topK,
      embedding: contract,
      segments,
    },
    answer: { provider, model, promptVersion: env.qa.promptVersion, faqCacheEnabled: env.qa.faqCacheEnabled, dailyLimit: env.qa.dailyLimit, tokens },
    pipeline: { ...python, queue: queue.snapshot(), batchPipelineEnabled: env.stt.batchPipelineEnabled },
    youtube: youtubeUpload.snapshot(),
    line: {
      configured: lineClient.isConfigured() && Boolean(env.line.channelSecret),
      basicId: env.line.basicId || null,
      simulator: lineClient.isSimulatorEnabled(),
    },
    mail: { configured: isMailConfigured(), transport: env.mail.transport },
    shortScripts: { enabled: env.shortScript.automationEnabled },
    shortVoice: { provider: shortVoice.voiceProvider(), setting: env.shortVoice.provider, model: env.shortVoice.model, dailyLimit: env.shortVoice.dailyLimit },
    uploads: { dir: env.upload.dir, writable: isWritable(env.upload.dir), maxVideoSizeMb: env.upload.maxVideoSizeMb },
    warnings,
  };
}

function isWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

module.exports = { health, systemStatus };
