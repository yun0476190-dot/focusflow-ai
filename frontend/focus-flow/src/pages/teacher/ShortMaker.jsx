import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { usePublicConfig } from '../../lib/hooks.js';
import {
  base64ToArrayBuffer,
  buildTimeline,
  canRecordShorts,
  drawShortFrame,
  formatClock,
  pickRecorderType,
  segmentAt,
  shortDescription,
  SHORT_FPS,
  SHORT_HEIGHT,
  SHORT_WIDTH,
  SHORTS_MAX_SECONDS,
  SPEEDS,
} from '../../lib/shortRender.js';
import { Icon } from '../../components/Icons.jsx';
import { Alert, Button, Meter, Modal, useToast } from '../../components/ui.jsx';

const VOICE_MODES = [
  ['ai', 'AI 配音', 'AI 依每段旁白產生語音，畫面跟著語音走，念到的字幕會變亮。不用麥克風，也不用自己念。'],
  ['mic', '我來配音', '按下「開始錄製」後畫面自動播放，照著字幕念（已念到的字會變亮），麥克風的聲音會一起錄進影片。'],
  ['none', '不配音', '只有畫面與字幕、沒有聲音。可以下載後再用剪輯軟體加上配樂或旁白。'],
];
const FALLBACK_VOICES = [{ id: 'Kore', label: '沉穩' }];
const COUNTDOWN_SECONDS = 3;
// The voice starts this long after the recorder, so the first syllable is never cut.
const VOICE_START_DELAY = 0.1;

const fileNameFor = (title, extension) => `${String(title || 'short').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'short'}.${extension}`;
const hasNarration = (beat) => Boolean(String(beat.narration || '').trim());

function Segmented({ label, options, value, onChange, disabled }) {
  return (
    <div className="segmented segmented-sm" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key} className={value === key ? 'active' : ''} disabled={disabled} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * Makes the short from an approved script in the browser: the 8 beats are drawn as a vertical
 * video (字卡, subtitles, sources) and recorded with MediaRecorder, narrated by an AI voice
 * (one clip per beat from the voiceover API), by the teacher into the microphone, or not at
 * all. The result is uploaded as the script's short (or as a new file of `replaceAsset`) and
 * then goes through the usual review.
 */
export function ShortMaker({ script, version, courseId, courseTitle, replaceAsset = null, onClose, onDone }) {
  const payload = version.payload;
  const beats = payload.beats;
  const title = payload.title || script.topic;
  const evidenceByCode = useMemo(() => new Map(script.evidence.map((e) => [e.code, e])), [script.evidence]);
  const config = usePublicConfig();
  const voiceConfig = config?.shortVoice || null;
  const aiEnabled = Boolean(voiceConfig?.enabled);
  const voices = voiceConfig?.voices?.length ? voiceConfig.voices : FALLBACK_VOICES;
  const [chosenMode, setMode] = useState(null);
  const voiceMode = chosenMode ?? (aiEnabled ? 'ai' : 'mic');
  const [chosenVoice, setVoice] = useState(null);
  const voiceId = chosenVoice ?? voiceConfig?.defaultVoice ?? voices[0].id;
  const [speed, setSpeed] = useState('normal');

  // AI narration clips, decoded, per voice + speed + beat; kept while the dialog is open.
  const clips = useRef(new Map());
  const [clipsVersion, setClipsVersion] = useState(0);
  const clipKey = (voice, pace, index) => `${version.versionNo}|${voice}|${pace}|${index}`;
  /** Seconds of each beat's clip, or null while some clip is still missing. */
  const voiceSecondsFor = (voice, pace) => {
    const seconds = beats.map((beat, index) => (hasNarration(beat) ? clips.current.get(clipKey(voice, pace, index))?.duration : 0));
    return seconds.every((s) => Number.isFinite(s)) ? seconds : null;
  };
  const voiceSeconds = useMemo(
    () => (voiceMode === 'ai' ? voiceSecondsFor(voiceId, speed) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [voiceMode, voiceId, speed, beats, clipsVersion],
  );
  const timeline = useMemo(() => buildTimeline(beats, speed, voiceSeconds), [beats, speed, voiceSeconds]);

  // setup → (voicing →) (countdown →) playing → done → uploading; `recording` tells a take from a rehearsal.
  const [phase, setPhase] = useState('setup');
  const [recording, setRecording] = useState(false);
  const [clock, setClock] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [consent, setConsent] = useState(false);
  const [progress, setProgress] = useState(null);
  const [voicing, setVoicing] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const canvasRef = useRef(null);
  const meterRef = useRef(null);
  const session = useRef(null);
  const resultUrl = useRef(null);
  const audioRef = useRef(null);
  const voicingAbort = useRef(null);
  const previewSource = useRef(null);
  const toast = useToast();
  const supported = useMemo(() => canRecordShorts(window), []);
  const busy = ['countdown', 'playing', 'uploading'].includes(phase);

  const paint = (tl, t, { countdown = 0, aiVoice = voiceMode === 'ai' } = {}) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) drawShortFrame(ctx, { timeline: tl, t, title, courseTitle, evidenceByCode, countdown, aiVoice });
  };

  useEffect(() => {
    if (phase === 'setup') paint(timeline, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, timeline, voiceMode]);

  /** One AudioContext for the dialog, created (and resumed) from a click so it may play. */
  const audioContext = () => {
    if (!audioRef.current || audioRef.current.state === 'closed') audioRef.current = new AudioContext();
    audioRef.current.resume().catch(() => {});
    return audioRef.current;
  };

  const stopPreview = () => {
    try {
      previewSource.current?.stop();
    } catch {
      /* already stopped */
    }
    previewSource.current = null;
  };

  const release = (s) => {
    if (!s) return;
    clearInterval(s.timer);
    document.removeEventListener('visibilitychange', s.onHidden);
    s.mic?.getTracks().forEach((track) => track.stop());
    s.stream?.getTracks().forEach((track) => track.stop());
    s.audioContext?.close().catch(() => {});
    s.ai?.sources?.forEach((source) => {
      try {
        source.stop();
      } catch {
        /* never started */
      }
      source.disconnect();
    });
    s.ai?.dest?.stream.getTracks().forEach((track) => track.stop());
  };

  const abort = (message = null) => {
    const s = session.current;
    session.current = null;
    if (s) {
      s.aborted = true;
      if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
      release(s);
    }
    setError(message);
    setPhase('setup');
  };

  useEffect(
    () => () => {
      voicingAbort.current?.abort();
      stopPreview();
      const s = session.current;
      if (s) {
        s.aborted = true;
        if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
        release(s);
      }
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
      audioRef.current?.close().catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const fetchClip = async (ctx, index, signal) => {
    const key = clipKey(voiceId, speed, index);
    if (clips.current.has(key)) return clips.current.get(key);
    const clip = await api.scripts.voiceover(script.id, { versionNo: version.versionNo, beatIndex: index, voice: voiceId, speed }, { signal });
    const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(clip.audio));
    clips.current.set(key, buffer);
    return buffer;
  };

  /** Makes sure every beat has its AI clip; false when cancelled or failed (clips made so far stay). */
  const prepareVoice = async () => {
    const ctx = audioContext();
    const spoken = beats.map((beat, index) => index).filter((index) => hasNarration(beats[index]));
    const todo = spoken.filter((index) => !clips.current.has(clipKey(voiceId, speed, index)));
    if (!todo.length) return true;
    const controller = new AbortController();
    voicingAbort.current = controller;
    let done = spoken.length - todo.length;
    setVoicing({ done, total: spoken.length });
    setPhase('voicing');
    try {
      for (const index of todo) {
        await fetchClip(ctx, index, controller.signal);
        done += 1;
        setVoicing({ done, total: spoken.length });
      }
      return true;
    } catch (e) {
      if (e?.name !== 'AbortError') setError(e?.message || 'AI 配音產生失敗，請稍後再試');
      return false;
    } finally {
      voicingAbort.current = null;
      setVoicing(null);
      setClipsVersion((v) => v + 1);
      setPhase('setup');
    }
  };

  const preview = async () => {
    setError(null);
    stopPreview();
    const ctx = audioContext();
    setPreviewing(true);
    try {
      const buffer = await fetchClip(ctx, Math.max(0, beats.findIndex(hasNarration)));
      setClipsVersion((v) => v + 1);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start();
      previewSource.current = source;
    } catch (e) {
      setError(e?.message || 'AI 配音產生失敗，請稍後再試');
    } finally {
      setPreviewing(false);
    }
  };

  const startRecorder = (s) => {
    const type = pickRecorderType((mime) => window.MediaRecorder.isTypeSupported(mime));
    s.stream = canvasRef.current.captureStream(SHORT_FPS);
    s.mic?.getAudioTracks().forEach((track) => s.stream.addTrack(track));
    s.ai?.dest?.stream.getAudioTracks().forEach((track) => s.stream.addTrack(track));
    const recorder = new window.MediaRecorder(s.stream, { mimeType: type.mimeType, videoBitsPerSecond: 4_000_000, audioBitsPerSecond: 128_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    recorder.onstop = () => {
      if (s.aborted) return;
      const blob = new Blob(chunks, { type: (recorder.mimeType || type.mimeType).split(';')[0] });
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
      resultUrl.current = URL.createObjectURL(blob);
      setResult({ blob, url: resultUrl.current, extension: type.extension, voice: s.voice, voiceId: s.voiceId, seconds: s.timeline.duration });
      setPhase('done');
    };
    s.recorder = recorder;
    recorder.start();
  };

  /** Schedules every beat's clip on the audio clock; the frames then follow that clock. */
  const startVoice = (s) => {
    const { ctx } = s.ai;
    s.ai.t0 = ctx.currentTime + VOICE_START_DELAY;
    s.ai.sources = s.timeline.segments
      .map((segment) => {
        const buffer = clips.current.get(clipKey(s.voiceId, s.speed, segment.index));
        if (!buffer || !hasNarration(segment.beat)) return null;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        if (s.ai.dest) source.connect(s.ai.dest);
        source.start(s.ai.t0 + segment.start + segment.lead);
        return source;
      })
      .filter(Boolean);
  };

  const start = async (record) => {
    setError(null);
    stopPreview();
    const mode = voiceMode;
    if (mode === 'ai') {
      if (!aiEnabled) return;
      audioContext(); // inside the click, so the browser lets it play after the clips load
      if (!(await prepareVoice())) return;
    }
    let mic = null;
    if (record && mode === 'mic') {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch {
        setError('無法使用麥克風：請在瀏覽器網址列允許這個網站使用麥克風，或改選「AI 配音」或「不配音」。');
        return;
      }
    }
    const tl = buildTimeline(beats, speed, mode === 'ai' ? voiceSecondsFor(voiceId, speed) : null);
    const s = { voice: record ? mode : null, voiceId, speed, mic, aborted: false, timeline: tl };
    session.current = s;
    if (mode === 'ai') {
      const ctx = audioContext();
      s.ai = { ctx, dest: record ? ctx.createMediaStreamDestination() : null, sources: [] };
    }
    if (mic) {
      try {
        s.audioContext = new AudioContext();
        s.analyser = s.audioContext.createAnalyser();
        s.analyser.fftSize = 512;
        s.audioContext.createMediaStreamSource(mic).connect(s.analyser);
        s.levels = new Uint8Array(s.analyser.fftSize);
      } catch {
        s.analyser = null;
      }
    }
    // A hidden tab stops drawing, which would freeze the video: stop the take instead.
    s.onHidden = () => {
      if (document.hidden && session.current === s && s.voice) abort('錄製途中切換到其他分頁或視窗，畫面會停住，所以已停止錄製。請留在這個分頁重新錄製。');
    };
    document.addEventListener('visibilitychange', s.onHidden);
    setRecording(record);
    setClock(0);
    const countdown = record ? COUNTDOWN_SECONDS : 0;
    setPhase(countdown ? 'countdown' : 'playing');
    const options = { aiVoice: mode === 'ai' };
    const begin = performance.now();
    let playStart = null;
    let shown = -1;
    s.timer = setInterval(() => {
      const now = performance.now();
      if (playStart === null) {
        const waited = (now - begin) / 1000;
        if (waited < countdown) return paint(tl, 0, { ...options, countdown: countdown - Math.floor(waited) });
        playStart = now;
        paint(tl, 0, options);
        if (record) startRecorder(s);
        if (s.ai) startVoice(s);
        setPhase('playing');
      }
      // The frames follow the audio clock, which stands still if the browser keeps audio blocked.
      if (s.ai && s.ai.ctx.state !== 'running' && now - playStart > 2000) {
        return abort('瀏覽器沒有讓 AI 配音開始播放，請再按一次「試播」或「開始錄製」。');
      }
      const t = s.ai ? Math.max(0, s.ai.ctx.currentTime - s.ai.t0) : (now - playStart) / 1000;
      paint(tl, Math.min(t, tl.duration), options);
      if (s.analyser && meterRef.current) {
        s.analyser.getByteTimeDomainData(s.levels);
        let peak = 0;
        for (const v of s.levels) peak = Math.max(peak, Math.abs(v - 128));
        meterRef.current.style.width = `${Math.min(100, (peak / 128) * 160)}%`;
      }
      const quarter = Math.floor(t * 4);
      if (quarter !== shown) {
        shown = quarter;
        setClock(t);
      }
      if (t >= tl.duration + 0.4) {
        session.current = null;
        clearInterval(s.timer);
        if (s.recorder) {
          s.recorder.stop();
          release(s);
        } else {
          release(s);
          setPhase('setup');
        }
      }
    }, 1000 / SHORT_FPS);
  };

  const upload = async () => {
    if (result.voice === 'mic' && !consent) return setError('請先確認影片裡的聲音是你本人，或已取得當事人同意');
    setError(null);
    setPhase('uploading');
    setProgress(0);
    const file = new File([result.blob], fileNameFor(title, result.extension), { type: result.blob.type });
    try {
      const asset = replaceAsset
        ? await api.shorts.replaceFile(replaceAsset.id, file)
        : await api.courses.createShort(
            courseId,
            {
              file,
              title,
              description: shortDescription({ topic: script.topic, evidence: script.evidence, aiVoice: result.voice === 'ai' }),
              scriptId: script.id,
              // The opening beat and the description carry the AI disclosure; an AI voice or no
              // voice means there is nobody's likeness or voice in the video.
              aiDisclosureConfirmed: true,
              consentConfirmed: result.voice !== 'mic' || consent,
            },
            setProgress,
          );
      toast(replaceAsset ? '已換成新錄的影片，請重新審核' : '已建立短影片，請完成審核後發布');
      onDone(asset);
    } catch (e) {
      setError(e.message);
      setPhase('done');
    } finally {
      setProgress(null);
    }
  };

  const current = phase === 'playing' ? segmentAt(timeline, clock) : null;
  const tooLong = timeline.duration > SHORTS_MAX_SECONDS;
  const aiBlocked = voiceMode === 'ai' && !aiEnabled;
  const voiceLabel = (id) => voices.find((v) => v.id === id)?.label || id;

  return (
    <Modal
      open
      wide
      title={replaceAsset ? `用腳本重新製作：${title}` : `用腳本製作影片：${title}`}
      onClose={() => {
        if (busy) return;
        voicingAbort.current?.abort();
        onClose();
      }}
    >
      {!supported ? (
        <Alert tone="warning">這個瀏覽器不支援在網頁上錄製影片，請改用電腦版 Chrome 或 Edge；也可以自己拍攝剪輯後，到「短影片成品」上傳。</Alert>
      ) : (
        <div className="short-maker">
          <div className="short-maker-stage">
            {phase === 'done' || phase === 'uploading' ? (
              <video className="short-frame" src={result.url} controls playsInline aria-label="錄好的影片" />
            ) : (
              <canvas ref={canvasRef} className="short-frame" width={SHORT_WIDTH} height={SHORT_HEIGHT} aria-label="影片畫面預覽" />
            )}
          </div>
          <div className="stack short-maker-side">
            {phase === 'setup' ? (
              <>
                <div className="field">
                  <span className="field-label">配音</span>
                  <Segmented label="配音" options={VOICE_MODES} value={voiceMode} onChange={setMode} />
                  <div className="field-hint">{VOICE_MODES.find(([key]) => key === voiceMode)[2]}</div>
                </div>
                {voiceMode === 'ai' && !aiEnabled ? (
                  <Alert tone="warning">AI 配音還沒啟用：後端要設定 GEMINI_API_KEY（和 AI 助理用的是同一把 Gemini 金鑰），設定後重新啟動後端。也可以先改選「我來配音」或「不配音」。</Alert>
                ) : null}
                {voiceMode === 'ai' && aiEnabled ? (
                  <div className="field">
                    <span className="field-label">聲音</span>
                    <div className="row wrap">
                      <Segmented label="聲音" options={voices.map((v) => [v.id, v.label])} value={voiceId} onChange={setVoice} />
                      <Button size="sm" variant="ghost" icon="play" loading={previewing} onClick={preview}>
                        試聽
                      </Button>
                    </div>
                    {voiceConfig.provider === 'mock' ? (
                      <div className="field-hint">測試模式（SHORT_VOICE_PROVIDER=mock）：用嗡嗡的提示音代替真人語音，只用來測試流程。</div>
                    ) : (
                      <div className="field-hint">「試聽」會念第一段。產生過的配音會保存，重錄或下次再做都不用重新產生。</div>
                    )}
                  </div>
                ) : null}
                <div className="field">
                  <span className="field-label">語速</span>
                  <Segmented label="語速" options={Object.entries(SPEEDS).map(([key, s]) => [key, s.label])} value={speed} onChange={setSpeed} />
                  <div className="field-hint">
                    {voiceMode !== 'ai'
                      ? `每段的長度依字幕字數與語速計算，全片約 ${formatClock(timeline.duration)}。先按「試播」順一次，再正式錄製。`
                      : voiceSeconds
                        ? `AI 配音已備妥，每段長度跟著語音走，全片 ${formatClock(timeline.duration)}。`
                        : `按「試播」或「開始錄製」時會先產生 ${beats.filter(hasNarration).length} 段配音（第一次約需半分鐘到一分鐘），全片約 ${formatClock(timeline.duration)}。`}
                  </div>
                </div>
                {tooLong ? <Alert tone="warning">全片超過 3 分鐘，YouTube 不會把它當成 Shorts。可以把語速調快，或回到腳本要求修改得短一點。</Alert> : null}
              </>
            ) : null}

            {phase === 'voicing' && voicing ? (
              <>
                <p className="short-maker-clock">
                  正在產生 AI 配音 {voicing.done} / {voicing.total} 段…
                </p>
                <Meter value={voicing.done} max={voicing.total} label="AI 配音進度" />
                <p className="muted small">每段約需幾秒鐘。產生好的段落會保存，取消後再按一次會從沒做完的地方繼續。</p>
              </>
            ) : null}

            {phase === 'countdown' || phase === 'playing' ? (
              <>
                <p className="short-maker-clock">
                  {recording ? <span className="rec-dot" aria-hidden="true" /> : null}
                  {phase === 'countdown' ? '準備開始…' : `${recording ? '錄製中' : '試播中'} ${formatClock(clock)} / ${formatClock(timeline.duration)}`}
                </p>
                {recording && session.current?.mic ? (
                  <div className="mic-meter" aria-label="麥克風音量">
                    <span ref={meterRef} />
                  </div>
                ) : null}
                <p className="muted small">
                  {session.current?.ai
                    ? `AI 配音（${voiceLabel(session.current.voiceId)}）播放中，畫面會跟著語音走。${recording ? '錄製時請留在這個分頁。' : '試播不會錄影。'}`
                    : recording
                      ? '照著畫面上的字幕念，已念到的字會變亮。錄製時請留在這個分頁。'
                      : '試播不會錄影，只是讓你看節奏。'}
                </p>
              </>
            ) : null}

            {phase === 'done' || phase === 'uploading' ? (
              <>
                <Alert tone="good">錄好了（{formatClock(result.seconds)}）。先在左邊播放確認，滿意就上傳；不滿意可以重新錄製。</Alert>
                <p className="muted small">
                  {result.voice === 'ai'
                    ? `旁白是 AI 合成語音（${voiceLabel(result.voiceId)}）。影片片頭和說明已自動標示「AI 協助製作腳本與配音」，並列出內容出自哪幾段課程影片。上傳後還要經過審核才會發布。`
                    : '影片片頭和說明已自動加上「AI 協助製作腳本」的揭露，並列出內容出自哪幾段課程影片。上傳後還要經過審核才會發布。'}
                </p>
                {result.voice === 'mic' ? (
                  <label className="check">
                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} disabled={phase === 'uploading'} />
                    影片裡的聲音是我本人（或已取得當事人同意）
                  </label>
                ) : null}
              </>
            ) : null}

            {error ? <p className="form-error">{error}</p> : null}

            <ol className="short-maker-beats">
              {timeline.segments.map((s) => (
                <li key={s.beat.key} className={current?.index === s.index ? 'current' : ''}>
                  <span className="timestamp">{formatClock(s.start)}</span> {s.beat.label}
                </li>
              ))}
            </ol>

            <div className="row wrap">
              {phase === 'setup' ? (
                <>
                  <Button icon="play" disabled={aiBlocked} onClick={() => start(false)}>
                    試播
                  </Button>
                  <Button variant="primary" icon="video" disabled={aiBlocked} onClick={() => start(true)}>
                    開始錄製
                  </Button>
                </>
              ) : null}
              {phase === 'voicing' ? (
                <Button variant="ghost" icon="x" onClick={() => voicingAbort.current?.abort()}>
                  取消
                </Button>
              ) : null}
              {phase === 'countdown' || phase === 'playing' ? (
                <Button variant="danger" icon="x" onClick={() => abort()}>
                  {recording ? '停止（不保存）' : '停止試播'}
                </Button>
              ) : null}
              {phase === 'done' || phase === 'uploading' ? (
                <>
                  <Button variant="primary" icon="upload" loading={phase === 'uploading'} onClick={upload}>
                    {phase === 'uploading' && progress !== null ? `上傳中 ${Math.round(progress * 100)}%` : replaceAsset ? '換成這支影片' : '上傳成短影片'}
                  </Button>
                  <a className="btn btn-secondary" href={result.url} download={fileNameFor(title, result.extension)}>
                    <Icon name="download" size={17} />
                    <span>下載</span>
                  </a>
                  <Button variant="ghost" icon="refresh" disabled={phase === 'uploading'} onClick={() => setPhase('setup')}>
                    重新錄製
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
