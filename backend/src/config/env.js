'use strict';

const path = require('path');

require('dotenv').config({ path: process.env.DOTENV_PATH || path.resolve(__dirname, '../../.env') });

const EXAMPLE_JWT_SECRET = 'change-me-to-a-long-random-string';

function str(name, fallback = '') {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : String(value).trim();
}

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function float(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function list(name, fallback = []) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

const repoRoot = path.resolve(__dirname, '../../..');
const nodeEnv = str('NODE_ENV', 'development');

const env = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port: int('PORT', 4000),
  // Render sets RENDER_EXTERNAL_URL (https://<service>.onrender.com) for every web service.
  publicAppUrl: str('PUBLIC_APP_URL', str('RENDER_EXTERNAL_URL', 'http://localhost:5173')),
  backendInternalUrl: str('BACKEND_INTERNAL_URL', `http://127.0.0.1:${int('PORT', 4000)}`),
  allowedOrigins: list('ALLOWED_ORIGINS', ['http://localhost:5173', 'http://127.0.0.1:5173']),

  mongodbUri: str('MONGODB_URI', 'memory'),
  mongodbDbName: str('MONGODB_DB_NAME', 'focusflow'),
  demoSeedEnabled: bool('DEMO_SEED_ENABLED', false),
  // Ping our own public URL so a free Render service never spins down (see keepAlive.service).
  keepAlive: {
    enabled: bool('KEEP_AWAKE', false),
    url: str('KEEP_ALIVE_URL', ''), // default: $RENDER_EXTERNAL_URL/api/health
    intervalMinutes: int('KEEP_ALIVE_INTERVAL_MINUTES', 10),
  },
  // Production demo seeding never uses the published admin password: it must come from here.
  demoAdminPassword: str('DEMO_ADMIN_PASSWORD', ''),

  jwtSecret: str('JWT_SECRET', ''),
  jwtExpiresIn: str('JWT_EXPIRES_IN', '7d'),
  mediaTokenTtlSeconds: int('MEDIA_TOKEN_TTL_SECONDS', 3600),

  login: {
    maxAttempts: int('LOGIN_MAX_ATTEMPTS', 5),
    windowMinutes: int('LOGIN_WINDOW_MINUTES', 15),
    lockMinutes: int('LOGIN_LOCK_MINUTES', 15),
  },

  passwordReset: {
    codeTtlMinutes: int('PASSWORD_RESET_CODE_TTL_MINUTES', 10),
    maxAttempts: int('PASSWORD_RESET_MAX_ATTEMPTS', 5),
    resendIntervalSeconds: int('PASSWORD_RESET_RESEND_SECONDS', 60),
  },

  mail: {
    transport: str('MAIL_TRANSPORT', 'smtp'), // smtp | console
    host: str('SMTP_HOST', ''),
    port: int('SMTP_PORT', 587),
    secure: bool('SMTP_SECURE', false),
    user: str('SMTP_USER', ''),
    pass: str('SMTP_PASS', ''),
    from: str('SMTP_FROM', ''),
  },

  qa: {
    vectorSearchMode: str('QA_VECTOR_SEARCH_MODE', 'memory'), // memory | atlas
    atlasVectorIndexName: str('QA_ATLAS_VECTOR_INDEX_NAME', ''),
    topK: int('QA_TOP_K', 15),
    numCandidates: int('QA_NUM_CANDIDATES', 150),
    maxQuestionLength: int('QA_MAX_QUESTION_LENGTH', 500),
    dailyLimit: int('QA_DAILY_LIMIT', 5),
    monthlyTokenLimitGlobal: int('QA_MONTHLY_TOKEN_LIMIT_GLOBAL', 2_000_000),
    monthlyTokenLimitPerUser: int('QA_MONTHLY_TOKEN_LIMIT_PER_USER', 200_000),
    faqCacheEnabled: bool('FAQ_CACHE_ENABLED', true),
    faqSimilarityThreshold: float('FAQ_SIMILARITY_THRESHOLD', 0.95),
    faqMaxPerCourse: int('FAQ_MAX_PER_COURSE', 200),
    maxConversationTurns: int('MAX_CONVERSATION_TURNS', 4),
    citationLimit: int('QA_CITATION_LIMIT', 3),
    hierarchicalRetrievalEnabled: bool('HIERARCHICAL_RETRIEVAL_ENABLED', false),
    promptVersion: str('QA_PROMPT_VERSION', 'qa_prompt_v4'),
    // Segments scoring below this cosine are not treated as evidence (template answers and
    // the "no relevant segment" short-circuit). Model answers still decide via `used`.
    minRelevanceScore: float('QA_MIN_RELEVANCE_SCORE', 0.12),
  },

  embedding: {
    provider: str('EMBEDDING_PROVIDER', 'mock'), // mock | gemini
    model: str('EMBEDDING_MODEL', 'gemini-embedding-2'),
    dimension: int('EMBEDDING_DIMENSION', 3072),
    instructionVersion: str('EMBEDDING_INSTRUCTION_VERSION', 'retrieval_prefix_v1'),
    normalizationVersion: str('EMBEDDING_NORMALIZATION_VERSION', 'l2_unit_v1'),
    contractVersion: str('EMBEDDING_CONTRACT_VERSION', 'text_search_contract_v2'),
    generationVersion: str('EMBEDDING_GENERATION_VERSION', 'text_search_generation_v2'),
  },

  answer: {
    provider: str('ANSWER_PROVIDER', 'template'), // template | gemini | openai
    model: str('ANSWER_MODEL', 'gemini-3.5-flash-lite'),
    // Tried in order when the model above is overloaded, times out or is retired.
    fallbackModels: list('ANSWER_FALLBACK_MODELS', ['gemini-3.5-flash-lite', 'gemini-3.8-flash']),
    openaiModel: str('OPENAI_ANSWER_MODEL', 'gpt-4o-mini'),
    temperature: float('ANSWER_TEMPERATURE', 0.2),
    timeoutMs: int('ANSWER_TIMEOUT_MS', 45_000), // whole budget, all models together
    attemptTimeoutMs: int('ANSWER_ATTEMPT_TIMEOUT_MS', 20_000), // one model
    // When every model fails, answer extractively from the transcript instead of erroring.
    templateFallback: bool('ANSWER_TEMPLATE_FALLBACK', true),
  },

  geminiApiKey: str('GEMINI_API_KEY', ''),
  openaiApiKey: str('OPENAI_API_KEY', ''),

  collections: {
    segmentText: str('VIDEO_SEGMENT_COLLECTION', 'video_segments_text'),
    segmentParent: str('VIDEO_SEGMENT_PARENT_COLLECTION', 'video_segments_parent'),
    segmentVideo: str('VIDEO_SEGMENT_VIDEO_COLLECTION', 'video_segments_video'),
  },

  upload: {
    dir: path.resolve(str('UPLOAD_DIR', path.join(repoRoot, 'backend', 'uploads'))),
    maxVideoSizeMb: int('MAX_VIDEO_SIZE_MB', 500),
    maxBatchFiles: int('MAX_BATCH_FILES', 10),
    // Course videos and shorts are kept in MongoDB (GridFS). Atlas M0 holds 512 MB in all, and a
    // full database refuses every write, so media stops here and leaves room for the app's data.
    mediaStorageLimitMb: int('MEDIA_STORAGE_LIMIT_MB', 300),
  },

  stt: {
    autoProcess: bool('STT_AUTO_PROCESS', true),
    pythonPath: str('STT_PYTHON_PATH', ''),
    scriptPath: str('STT_SCRIPT_PATH', path.join(repoRoot, 'STT_Whisper', 'src', 'main.py')),
    batchScriptPath: str('STT_BATCH_SCRIPT_PATH', path.join(repoRoot, 'STT_Whisper', 'src', 'batch_main.py')),
    workDir: str('STT_WORK_DIR', path.join(repoRoot, 'STT_Whisper')),
    concurrency: int('VIDEO_PROCESSING_CONCURRENCY', 1),
    processingWebhookSecret: str('PROCESSING_WEBHOOK_SECRET', ''),
    batchPipelineEnabled: bool('VIDEO_BATCH_PIPELINE_ENABLED', false),
  },

  line: {
    channelSecret: str('LINE_CHANNEL_SECRET', ''),
    channelAccessToken: str('LINE_CHANNEL_ACCESS_TOKEN', ''),
    basicId: str('LINE_BOT_BASIC_ID', ''),
    addFriendUrl: str('LINE_BOT_ADD_FRIEND_URL', ''),
    apiBase: str('LINE_API_BASE', 'https://api.line.me'),
    // Web chat that stands in for LINE: auto = only while the Messaging API keys are missing | on | off
    simulator: str('LINE_SIMULATOR', 'auto').toLowerCase(),
  },

  youtube: {
    uploadMode: str('YOUTUBE_UPLOAD_MODE', 'disabled'), // disabled | live | mock
    clientId: str('YOUTUBE_CLIENT_ID', ''),
    clientSecret: str('YOUTUBE_CLIENT_SECRET', ''),
    refreshToken: str('YOUTUBE_REFRESH_TOKEN', ''),
    apiKey: str('YOUTUBE_API_KEY', ''),
    defaultPrivacy: str('YOUTUBE_DEFAULT_PRIVACY', 'unlisted'),
    maxAttempts: int('YOUTUBE_UPLOAD_MAX_ATTEMPTS', 3),
    recoveryEnabled: bool('YOUTUBE_UPLOAD_RECOVERY_ENABLED', false),
    staleUploadMinutes: int('YOUTUBE_UPLOAD_STALE_MINUTES', 60),
    localCleanupEnabled: bool('YOUTUBE_LOCAL_CLEANUP_ENABLED', false),
    shortsSyncEnabled: bool('SHORTS_SYNC_ENABLED', false),
    shortsSyncIntervalMinutes: int('SHORTS_SYNC_INTERVAL_MINUTES', 30),
  },

  shortScript: {
    automationEnabled: bool('SHORT_SCRIPT_AUTOMATION_ENABLED', false),
    maxGenerationAttempts: int('SHORT_SCRIPT_MAX_GENERATION_ATTEMPTS', 3),
    evidenceTopK: int('SHORT_SCRIPT_EVIDENCE_TOP_K', 6),
    topicSimilarityThreshold: float('SHORT_SCRIPT_TOPIC_SIMILARITY', 0.85),
  },

  // AI narration for shorts made from a script (text-to-speech, one clip per beat).
  shortVoice: {
    // auto = Gemini when GEMINI_API_KEY is set, otherwise off | gemini | mock (tones, dev/tests) | disabled
    provider: str('SHORT_VOICE_PROVIDER', 'auto').toLowerCase(),
    model: str('SHORT_VOICE_MODEL', 'gemini-3.8-flash-lite-tts'),
    // Tried in order when the model above is overloaded, out of quota or retired.
    fallbackModels: list('SHORT_VOICE_FALLBACK_MODELS', ['gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts']),
    timeoutMs: int('SHORT_VOICE_TIMEOUT_MS', 60_000), // one clip, all models together
    dailyLimit: int('SHORT_VOICE_DAILY_LIMIT', 120), // new clips per teacher per day; cached clips are free
  },
};

function assertProductionSafety() {
  if (!env.isProduction) return;
  const problems = [];
  if (!env.jwtSecret || env.jwtSecret === EXAMPLE_JWT_SECRET || env.jwtSecret.length < 32) {
    problems.push('JWT_SECRET must be set to a random value of at least 32 characters');
  }
  if (env.mongodbUri === 'memory') {
    problems.push('MONGODB_URI must point to a real MongoDB deployment in production');
  }
  if (env.embedding.provider === 'mock') {
    problems.push('EMBEDDING_PROVIDER=mock is not allowed in production');
  }
  if (problems.length) {
    throw new Error(`Unsafe production configuration:\n - ${problems.join('\n - ')}`);
  }
}

function resolveJwtSecret() {
  if (env.jwtSecret) return env.jwtSecret;
  // Development/test only: a stable per-process secret so a missing value never silently
  // weakens production (assertProductionSafety refuses to start there).
  if (!resolveJwtSecret.cached) {
    resolveJwtSecret.cached = `dev-only-${require('crypto').randomBytes(24).toString('hex')}`;
  }
  return resolveJwtSecret.cached;
}

module.exports = { env, repoRoot, assertProductionSafety, resolveJwtSecret, EXAMPLE_JWT_SECRET };
