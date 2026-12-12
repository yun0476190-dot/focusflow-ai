'use strict';

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const voice = require('../src/services/shortVoice.service');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

const original = { ...h.env.shortVoice, geminiApiKey: h.env.geminiApiKey, fetch: globalThis.fetch };
afterEach(() => {
  Object.assign(h.env.shortVoice, { provider: original.provider, dailyLimit: original.dailyLimit, model: original.model, fallbackModels: original.fallbackModels });
  h.env.geminiApiKey = original.geminiApiKey;
  globalThis.fetch = original.fetch;
});

const TEXTS = [
  '很多同學以為索引建越多越好，但是其實每次寫入都要維護索引，索引越多寫入越慢。',
  '索引的結構通常是 B+ 樹，查詢是對數時間，很適合範圍查詢。',
  '所以索引要建在常出現在 WHERE 和 JOIN 的欄位，低選擇性的欄位效益不高。',
];

async function approvedScript() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, TEXTS, { title: '索引' });
  const created = await h.call('POST', `/api/courses/${course._id}/short-scripts`, { token: teacher.token, body: { topic: '索引是不是越多越好' } });
  const id = created.body.data.id;
  const gen = await h.call('POST', `/api/short-scripts/${id}/generate`, { token: teacher.token, body: {} });
  assert.equal(gen.status, 200, JSON.stringify(gen.body));
  return { teacher, student, id, beats: gen.body.data.versions[0].payload.beats };
}

const voiceover = (id, token, body) => h.call('POST', `/api/short-scripts/${id}/voiceover`, { token, body: { versionNo: 1, beatIndex: 0, ...body } });

function wavInfo(base64) {
  const wav = Buffer.from(base64, 'base64');
  return { riff: wav.toString('ascii', 0, 4), rate: wav.readUInt32LE(24), dataSize: wav.readUInt32LE(40), length: wav.length };
}

test('AI narration: one cached WAV clip per beat, checked inputs, daily limit', async () => {
  h.env.shortVoice.provider = 'mock';
  const { teacher, student, id, beats } = await approvedScript();

  const config = await h.call('GET', '/api/config/public');
  assert.equal(config.body.data.shortVoice.enabled, true);
  assert.deepEqual(config.body.data.shortVoice.voices.map((v) => v.id), ['Kore', 'Charon', 'Sulafat', 'Puck']);

  const first = await voiceover(id, teacher.token, { voice: 'Kore', speed: 'normal' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const clip = first.body.data;
  assert.equal(clip.mimeType, 'audio/wav');
  assert.equal(clip.cached, false);
  const info = wavInfo(clip.audio);
  assert.equal(info.riff, 'RIFF');
  assert.equal(info.rate, 24000);
  assert.equal(info.dataSize, info.length - 44);
  // The mock hums one syllable per character at the chosen pace, like real speech would take.
  assert.ok(clip.durationSec > beats[0].narration.length / 6 && clip.durationSec < beats[0].narration.length / 2.5, `duration ${clip.durationSec}`);

  const again = await voiceover(id, teacher.token, { voice: 'Kore', speed: 'normal' });
  assert.equal(again.body.data.cached, true);
  assert.equal(again.body.data.audio, clip.audio);
  const slower = await voiceover(id, teacher.token, { voice: 'Kore', speed: 'slow' });
  assert.ok(slower.body.data.durationSec > clip.durationSec, 'slow takes longer');
  assert.equal(await h.models.UsageLog.countDocuments({ event: 'short_voice_generate' }), 2, 'cached clips are not counted');

  assert.equal((await voiceover(id, student.token, {})).status, 403);
  assert.equal((await voiceover(id, teacher.token, { voice: 'Nobody' })).status, 400);
  assert.equal((await voiceover(id, teacher.token, { speed: 'turbo' })).status, 400);
  assert.equal((await voiceover(id, teacher.token, { beatIndex: beats.length })).status, 400);
  assert.equal((await voiceover(id, teacher.token, { versionNo: 9 })).body.error.code, 'SHORT_SCRIPT_VERSION_NOT_FOUND');

  h.env.shortVoice.dailyLimit = 2;
  const limited = await voiceover(id, teacher.token, { beatIndex: 1 });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, 'SHORT_VOICE_DAILY_LIMIT');
  assert.equal((await voiceover(id, teacher.token, { voice: 'Kore', speed: 'normal' })).status, 200, 'cached clips still work over the limit');

  h.env.shortVoice.provider = 'auto'; // no GEMINI_API_KEY in tests
  const off = await voiceover(id, teacher.token, {});
  assert.equal(off.status, 503);
  assert.equal(off.body.error.code, 'SHORT_VOICE_NOT_CONFIGURED');
  assert.equal((await h.call('GET', '/api/config/public')).body.data.shortVoice.enabled, false);
});

/** Lets requests to the test server through and answers Gemini calls with `respond`. */
function stubGemini(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return original.fetch(url, init);
    const call = { model: String(url).match(/models\/([^:]+):/)[1], headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    const [status, payload] = respond(call, calls.length);
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

test('AI narration via Gemini: model fallback, style retry, raw PCM wrapped as WAV', async () => {
  h.env.shortVoice.provider = 'gemini';
  h.env.geminiApiKey = 'test-key';
  h.env.shortVoice.model = 'tts-a';
  h.env.shortVoice.fallbackModels = ['tts-b'];
  const { teacher, id, beats } = await approvedScript();
  const pcm = Buffer.alloc(24000 * 2 * 1.5); // 1.5 s of 24 kHz 16-bit silence
  const calls = stubGemini((call) => {
    if (call.model === 'tts-a') return [404, { error: { message: 'models/tts-a is not found' } }];
    if (call.body.contents[0].parts[0].speechMetadata) return [400, { error: { message: 'Unknown name "speechMetadata"' } }];
    return [200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }];
  });

  const res = await voiceover(id, teacher.token, { voice: 'Puck', speed: 'fast' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.model, 'tts-b');
  assert.equal(res.body.data.durationSec, 1.5);
  const info = wavInfo(res.body.data.audio);
  assert.equal(info.riff, 'RIFF');
  assert.equal(info.rate, 24000);
  assert.deepEqual(calls.map((c) => c.model), ['tts-a', 'tts-b', 'tts-b']);
  const sent = calls[0];
  assert.equal(sent.headers['x-goog-api-key'], 'test-key');
  assert.deepEqual(sent.body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(sent.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal(sent.body.contents[0].parts[0].text, beats[0].narration, 'the narration is read verbatim');
  assert.match(sent.body.contents[0].parts[0].speechMetadata.style, /稍快/);

  stubGemini(() => [429, { error: { message: 'Resource has been exhausted' } }]);
  const busy = await voiceover(id, teacher.token, { beatIndex: 1 });
  assert.equal(busy.status, 429);
  assert.equal(busy.body.error.code, 'SHORT_VOICE_RATE_LIMITED');

  stubGemini(() => [403, { error: { message: 'API key not valid' } }]);
  const denied = await voiceover(id, teacher.token, { beatIndex: 2 });
  assert.equal(denied.body.error.code, 'SHORT_VOICE_FAILED');
  assert.match(denied.body.error.message, /GEMINI_API_KEY/);
});

test('WAV helpers: a streamed WAV gets its sizes fixed, other formats are refused', () => {
  const pcm = Buffer.alloc(4800);
  const wav = voice.wavFromPcm(pcm, 24000);
  assert.equal(voice.wavDurationSec(wav), 0.1);
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffffff, 4);
  streamed.writeUInt32LE(0xffffffff, 40);
  const fixed = voice.normalizeAudio(streamed.toString('base64'), 'audio/wav');
  assert.equal(fixed.readUInt32LE(40), 4800);
  assert.equal(fixed.readUInt32LE(4), fixed.length - 8);
  assert.equal(voice.normalizeAudio(Buffer.from('ID3....').toString('base64'), 'audio/mpeg'), null);
  assert.equal(voice.wavDurationSec(voice.normalizeAudio(pcm.toString('base64'), 'audio/L16;rate=48000')), 0.05);
});
