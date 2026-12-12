import { describe, expect, test } from 'vitest';
import { base64ToArrayBuffer, buildTimeline, citationFor, formatClock, pickRecorderType, segmentAt, shortDescription, SPEEDS, wrapText } from '../src/lib/shortRender.js';

const beats = [
  { key: 'hook', label: '開場提問', narration: '你真的懂外來鍵嗎？', evidence: [] },
  { key: 'context', label: '情境', narration: '外來鍵參考另一張表的主鍵，用來維持兩張表之間的參考完整性，避免出現孤兒資料。', evidence: ['E1'] },
  { key: 'cta', label: '行動呼籲', narration: '回到課程影片看完整說明！', evidence: [] },
];

describe('buildTimeline', () => {
  test('each beat lasts long enough to read its narration, back to back', () => {
    const { segments, duration } = buildTimeline(beats, 'normal');
    expect(segments.map((s) => s.beat.key)).toEqual(['hook', 'context', 'cta']);
    expect(segments[0].start).toBe(0);
    segments.slice(1).forEach((s, i) => expect(s.start).toBe(segments[i].end));
    expect(duration).toBe(segments[2].end);
    const context = segments[1];
    expect(context.end - context.start).toBeGreaterThanOrEqual(beats[1].narration.length / SPEEDS.normal.charsPerSecond);
    expect(segments[0].end - segments[0].start).toBeGreaterThanOrEqual(3);
  });

  test('a slower speed makes a longer video', () => {
    expect(buildTimeline(beats, 'slow').duration).toBeGreaterThan(buildTimeline(beats, 'fast').duration);
  });

  test('with AI narration each beat follows its clip: 字卡 first, then the voice, then a breath', () => {
    const { segments, duration } = buildTimeline(beats, 'normal', [1.2, 9.04, 2.6]);
    expect(segments[0].end).toBe(3); // short clips still get the 3 s minimum
    expect(segments[1].lead).toBeGreaterThan(0);
    expect(segments[1].reading).toBe(9.04);
    expect(segments[1].end - segments[1].start).toBeGreaterThanOrEqual(segments[1].lead + 9.04);
    expect(segments[2].start).toBe(segments[1].end);
    expect(duration).toBe(segments[2].end);
    // A beat without narration has no voice to wait for.
    expect(buildTimeline([{ key: 'hook', narration: '' }], 'normal', [0]).segments[0]).toMatchObject({ lead: 0, reading: 0, end: 3 });
    // Until every clip is there, the timeline is the estimate from the text.
    expect(buildTimeline(beats, 'normal', [1.2, undefined, 2.6]).segments[1].lead).toBe(0);
  });

  test('base64ToArrayBuffer turns the API audio into bytes', () => {
    expect([...new Uint8Array(base64ToArrayBuffer('UklGRg=='))]).toEqual([0x52, 0x49, 0x46, 0x46]);
  });

  test('segmentAt finds the beat playing at a time, and the last one after the end', () => {
    const timeline = buildTimeline(beats);
    expect(segmentAt(timeline, 0).beat.key).toBe('hook');
    expect(segmentAt(timeline, timeline.segments[1].start + 0.1).beat.key).toBe('context');
    expect(segmentAt(timeline, timeline.duration + 5).beat.key).toBe('cta');
    expect(segmentAt(buildTimeline([]), 1)).toBeNull();
  });
});

describe('wrapText', () => {
  const measure = (text) => text.length * 10;

  test('Chinese breaks anywhere, Latin words and SQL keywords stay whole', () => {
    expect(wrapText('外來鍵參考另一張表的主鍵', 50, measure)).toEqual(['外來鍵參考', '另一張表的', '主鍵']);
    expect(wrapText('用 FOREIGN KEY 宣告', 90, measure)).toEqual(['用 FOREIGN', 'KEY 宣告']);
  });

  test('closing punctuation never starts a line', () => {
    expect(wrapText('一二三四五。六', 50, measure)).toEqual(['一二三四五。', '六']);
  });

  test('empty text has no lines', () => {
    expect(wrapText('', 100, measure)).toEqual([]);
  });
});

describe('pickRecorderType', () => {
  test('prefers MP4, falls back to WebM (Firefox), and null without MediaRecorder', () => {
    expect(pickRecorderType(() => true)).toEqual({ mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', extension: 'mp4' });
    expect(pickRecorderType((type) => type.startsWith('video/webm'))).toMatchObject({ extension: 'webm' });
    expect(pickRecorderType(() => false)).toBeNull();
    expect(pickRecorderType(undefined)).toBeNull();
  });
});

describe('sources', () => {
  const evidence = [
    { code: 'E1', videoTitle: '主鍵與外來鍵', startSec: 192 },
    { code: 'E2', videoTitle: '主鍵與外來鍵', startSec: 192 },
    { code: 'E3', videoTitle: '正規化', startSec: 65 },
  ];
  const byCode = new Map(evidence.map((e) => [e.code, e]));

  test('a beat cites the lecture and time its facts come from, once each', () => {
    expect(citationFor({ evidence: ['E1', 'E2', 'E3'] }, byCode)).toBe('出處：《主鍵與外來鍵》 3:12、《正規化》 1:05');
    expect(citationFor({ evidence: [] }, byCode)).toBe('');
  });

  test('the description lists the sources and discloses the AI script', () => {
    const text = shortDescription({ topic: '外來鍵的作用是什麼？', evidence });
    expect(text).toContain('主題：外來鍵的作用是什麼？');
    expect(text).toContain('・《主鍵與外來鍵》 3:12');
    expect(text.match(/主鍵與外來鍵/g)).toHaveLength(1);
    const later = shortDescription({ evidence: [{ videoTitle: '正規化', startSec: 300 }, { videoTitle: '正規化', startSec: 60 }] });
    expect(later.indexOf('1:00')).toBeLessThan(later.indexOf('5:00'));
    expect(text).toContain('AI');
    expect(text).not.toContain('AI 合成語音');
    expect(shortDescription({ topic: '外來鍵', evidence, aiVoice: true })).toContain('旁白為 AI 合成語音');
  });

  test('formatClock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(75.4)).toBe('1:15');
  });
});
