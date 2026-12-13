import { useEffect, useState } from 'react';
import { api, apiUrl } from '../../lib/api.js';
import { useAsync, useDocumentTitle, usePublicConfig } from '../../lib/hooks.js';
import { setQueryParam, useQueryParam } from '../../lib/router.jsx';
import {
  ASSET_STATUS_LABELS,
  BEAT_LABELS,
  formatDateTime,
  formatSeconds,
  REVIEW_REASON_LABELS,
  REVIEW_STATUS_LABELS,
  SCRIPT_STATUS_LABELS,
} from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Alert, Badge, Button, Card, Empty, ErrorBox, Field, FileDrop, Modal, PageHeader, Spinner, Tabs, useConfirm, useToast } from '../../components/ui.jsx';
import { ShortMaker } from './ShortMaker.jsx';

/* ------------------------------------------------------------------ topics */

function TopicsTab({ courseId, onCreated }) {
  const topics = useAsync(() => api.courses.scriptTopics(courseId), [courseId]);
  const [custom, setCustom] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const toast = useToast();

  const create = async (topic, sourceQuestions, key) => {
    setBusyKey(key);
    try {
      const script = await api.courses.createScript(courseId, { topic, sourceQuestions });
      toast(`已建立腳本，凍結 ${script.evidence?.length || 0} 段證據`);
      onCreated(script.id);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="stack-lg">
      <Card title="自訂主題">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom.trim()) create(custom.trim(), [], 'custom');
          }}
        >
          <input className="input grow" maxLength={60} placeholder="例如：索引是不是越多越好？" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="自訂主題" />
          <Button variant="primary" type="submit" icon="plus" loading={busyKey === 'custom'} disabled={!custom.trim()}>
            建立腳本
          </Button>
        </form>
      </Card>
      <Card title="依學生提問聚類的候選主題" subtitle="近 90 天問題，語意相近者合併；依提問人數排序">
        <ErrorBox error={topics.error} onRetry={topics.reload} />
        {topics.loading ? (
          <Spinner />
        ) : !topics.data?.length ? (
          <Empty icon="sparkle" title="目前沒有新的候選主題">學生提問累積後會出現在這裡。</Empty>
        ) : (
          <ul className="topic-list">
            {topics.data.map((t) => (
              <li key={t.topicKey} className="topic">
                <div className="topic-main">
                  <strong>{t.topic}</strong>
                  <span className="muted small">
                    {t.uniqueAskerCount} 位學生・{t.askCount} 次提問
                    {t.noMatchCount ? <span className="text-warning">・{t.noMatchCount} 次資料不足</span> : null}
                  </span>
                  <details>
                    <summary className="small">相似問題（{t.sourceQuestions.length}）</summary>
                    <ul className="small muted">
                      {t.sourceQuestions.map((q) => (
                        <li key={q.question}>
                          {q.question}（{q.askCount}）
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
                <Button icon="sparkle" loading={busyKey === t.topicKey} onClick={() => create(t.topic, t.sourceQuestions, t.topicKey)}>
                  建立腳本
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ scripts */

function Beats({ payload, evidenceByCode }) {
  if (!payload?.beats) return null;
  return (
    <ol className="beats">
      {payload.beats.map((beat) => (
        <li key={beat.key} className="beat">
          <div className="beat-key">{BEAT_LABELS[beat.key] || beat.key}</div>
          <div className="beat-body">
            <p>{beat.narration}</p>
            {beat.onScreenText ? <p className="beat-screen">畫面字卡：{beat.onScreenText}</p> : null}
            {beat.evidence?.length ? (
              <div className="beat-evidence">
                {beat.evidence.map((code) => (
                  <span key={code} className="chip chip-sm" title={evidenceByCode.get(code)?.rawText}>
                    {code}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function ScriptDetail({ scriptId, onChanged, courseId, courseTitle, onMade }) {
  const script = useAsync(() => api.scripts.get(scriptId), [scriptId]);
  const [making, setMaking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [feedbackType, setFeedbackType] = useState('narrative');
  const [busy, setBusy] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();

  const run = async (key, fn, message) => {
    setBusy(key);
    try {
      await fn();
      if (message) toast(message);
      setFeedback('');
      await script.reload({ silent: true });
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
      if (e.code === 'SHORT_SCRIPT_VERSION_STALE') script.reload({ silent: true });
    } finally {
      setBusy(null);
    }
  };

  if (script.loading) return <Spinner />;
  if (script.error) return <ErrorBox error={script.error} onRetry={script.reload} />;
  const s = script.data;
  const latest = s.versions[s.versions.length - 1];
  const evidenceByCode = new Map(s.evidence.map((e) => [e.code, e]));
  const canGenerate = !['approved', 'dismissed'].includes(s.status);
  const reviewable = s.status === 'generated' && latest;

  return (
    <div className="stack-lg">
      <div className="row spread wrap">
        <div>
          <h2 className="h2">{latest?.payload?.title || s.topic}</h2>
          <div className="row wrap">
            <Badge status={s.status} label={SCRIPT_STATUS_LABELS[s.status]} />
            <span className="muted small">主題：{s.topic}</span>
            {latest ? <span className="muted small">第 {latest.versionNo} 版・{formatDateTime(latest.generatedAt)}</span> : null}
          </div>
        </div>
        <div className="row">
          {s.status === 'dismissed' ? (
            <Button icon="refresh" loading={busy === 'restore'} onClick={() => run('restore', () => api.scripts.restore(s.id), '已還原')}>
              還原
            </Button>
          ) : s.status !== 'approved' ? (
            <Button
              variant="ghost"
              icon="archive"
              onClick={async () => {
                const reason = window.prompt('捨棄原因（選填）', '');
                if (reason === null) return;
                run('dismiss', () => api.scripts.dismiss(s.id, reason), '已捨棄');
              }}
            >
              捨棄
            </Button>
          ) : null}
        </div>
      </div>
      {s.status === 'dismissed' && s.dismissReason ? <Alert tone="warning">捨棄原因：{s.dismissReason}</Alert> : null}
      {s.status === 'approved' && latest ? (
        <Alert tone="info">
          <div className="row spread wrap">
            <span>腳本已核准，下一步是做成影片：直接用這份腳本產生直式影片（可以邊播邊配音），或自己拍攝剪輯後到「短影片成品」上傳。</span>
            <Button variant="primary" icon="film" onClick={() => setMaking(true)}>
              用腳本製作影片
            </Button>
          </div>
        </Alert>
      ) : null}
      {making ? (
        <ShortMaker
          script={s}
          version={latest}
          courseId={courseId}
          courseTitle={courseTitle}
          onClose={() => setMaking(false)}
          onDone={(asset) => {
            setMaking(false);
            onMade(asset);
          }}
        />
      ) : null}
      {latest?.rejectedAsAsset ? <Alert tone="warning">依此版本製作的短影片曾因「內容錯誤」被退回，建議產生新版本。</Alert> : null}

      <div className="grid-2 gap-lg align-start">
        <Card title={latest ? '腳本（八段敘事）' : '尚未產生腳本'} subtitle={latest?.payload?.visualMetaphor ? `視覺比喻：${latest.payload.visualMetaphor}` : null}>
          {latest ? <Beats payload={latest.payload} evidenceByCode={evidenceByCode} /> : <p className="muted">證據已凍結，按下「產生腳本」建立第一版。</p>}
          {canGenerate ? (
            <div className="stack script-actions">
              <Field label={latest ? '修改意見（選填）' : null}>
                {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} placeholder="例如：開場更口語、例子換成學生熟悉的情境" value={feedback} onChange={(e) => setFeedback(e.target.value)} />}
              </Field>
              {latest ? (
                <div className="segmented segmented-sm" role="radiogroup" aria-label="意見類型">
                  {[
                    ['narrative', '敘事調整（沿用證據）'],
                    ['retrieval', '重新檢索證據'],
                  ].map(([value, label]) => (
                    <button key={value} type="button" role="radio" aria-checked={feedbackType === value} className={feedbackType === value ? 'active' : ''} onClick={() => setFeedbackType(value)}>
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="row wrap">
                <Button
                  variant={reviewable ? 'secondary' : 'primary'}
                  icon="sparkle"
                  loading={busy === 'generate'}
                  onClick={() => run('generate', () => api.scripts.generate(s.id, feedback.trim() ? { feedback: feedback.trim(), feedbackType } : {}), '已產生新版本')}
                >
                  {latest ? '產生新版本' : '產生腳本'}
                </Button>
                {reviewable ? (
                  <>
                    <Button variant="primary" icon="check" loading={busy === 'approve'} onClick={() => run('approve', () => api.scripts.review(s.id, { decision: 'approve', versionNo: latest.versionNo }), '腳本已核准')}>
                      核准第 {latest.versionNo} 版
                    </Button>
                    <Button
                      icon="edit"
                      loading={busy === 'changes'}
                      disabled={!feedback.trim()}
                      title={feedback.trim() ? '' : '請先填寫修改意見'}
                      onClick={() => run('changes', () => api.scripts.review(s.id, { decision: 'request_changes', versionNo: latest.versionNo, feedback: feedback.trim(), feedbackType }), '已記錄修改意見')}
                    >
                      要求修改
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </Card>
        <Card title={`凍結證據（${s.evidence.length}）`} subtitle={`凍結於 ${formatDateTime(s.evidenceFrozenAt)}；腳本每段都必須引用這些片段`}>
          <ol className="evidence">
            {s.evidence.map((e) => (
              <li key={e.code}>
                <div className="row">
                  <span className="chip chip-sm">{e.code}</span>
                  <span className="small">
                    {e.videoTitle} <span className="timestamp">{formatSeconds(e.startSec)}</span>
                  </span>
                  {e.expandedFrom ? <span className="muted small">（延伸自 {e.expandedFrom}）</span> : null}
                </div>
                <p className="small">{e.rawText}</p>
              </li>
            ))}
          </ol>
        </Card>
      </div>
      {s.versions.length > 1 ? (
        <Card title="版本紀錄">
          {s.versions
            .slice(0, -1)
            .reverse()
            .map((v) => (
              <details key={v.versionNo} className="version">
                <summary>
                  第 {v.versionNo} 版・{formatDateTime(v.generatedAt)}
                  {v.feedback ? <span className="muted small">　意見：{v.feedback}</span> : null}
                </summary>
                <Beats payload={v.payload} evidenceByCode={evidenceByCode} />
              </details>
            ))}
        </Card>
      ) : null}
    </div>
  );
}

function ScriptsTab({ courseId, courseTitle, selectedId, onSelect, onMade }) {
  const [status, setStatus] = useState('');
  const scripts = useAsync(() => api.courses.scripts(courseId, { status: status || undefined }), [courseId, status]);
  if (selectedId) {
    return (
      <>
        <button type="button" className="back-link link-btn" onClick={() => onSelect(null)}>
          ← 腳本列表
        </button>
        <ScriptDetail scriptId={selectedId} courseId={courseId} courseTitle={courseTitle} onMade={onMade} onChanged={() => scripts.reload({ silent: true })} />
      </>
    );
  }
  return (
    <Card
      title="短影片腳本"
      actions={
        <select className="input input-sm" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="狀態">
          <option value="">全部狀態</option>
          {Object.entries(SCRIPT_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      }
    >
      <ErrorBox error={scripts.error} onRetry={scripts.reload} />
      {scripts.loading ? (
        <Spinner />
      ) : !scripts.data?.length ? (
        <Empty icon="sparkle" title="還沒有腳本">從「候選主題」建立第一個腳本。</Empty>
      ) : (
        <ul className="script-list">
          {scripts.data.map((s) => (
            <li key={s.id}>
              <button type="button" className="script-item" onClick={() => onSelect(s.id)}>
                <span>
                  <strong>{s.title || s.topic}</strong>
                  <span className="muted small"> {s.versionCount ? `・${s.versionCount} 個版本` : ''}</span>
                </span>
                <Badge status={s.status} label={SCRIPT_STATUS_LABELS[s.status]} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ assets */

function AssetPreview({ asset }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (asset.playback?.type !== 'local') return undefined;
    let alive = true;
    api.shorts
      .mediaToken(asset.id)
      .then((r) => alive && setSrc(apiUrl(r.url)))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [asset.id, asset.generationVersion, asset.playback?.type]);
  if (asset.playback?.type === 'youtube') {
    return <iframe className="short-frame" src={`https://www.youtube.com/embed/${asset.playback.youtubeVideoId}`} title={asset.title} allowFullScreen />;
  }
  if (error) return <div className="short-frame short-error">{error}</div>;
  if (!src) return <div className="short-frame short-error">{asset.playback?.type === 'none' ? '沒有可播放的檔案' : <span className="spinner" />}</div>;
  return <video className="short-frame" src={src} controls playsInline onError={() => setError('影片檔無法播放，可能已遺失：請封存後重新上傳。')} />;
}

/** Same formats as the server accepts (upload.middleware SHORT_VIDEO_EXTENSIONS). */
const SHORT_FILE_TYPES = 'video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm';

/**
 * The approved script a short was made from, to check the video against while reviewing; a
 * short made from a script can also be made again from it (as a new file version).
 */
function SourceScript({ asset, courseId, courseTitle, locked, onChanged }) {
  const script = useAsync(() => api.scripts.get(asset.sourceScriptId), [asset.sourceScriptId]);
  const [making, setMaking] = useState(false);
  if (script.loading) return null;
  if (script.error) return <p className="muted small">來源腳本無法讀取：{script.error.message}</p>;
  const s = script.data;
  const version = s.versions.find((v) => v.versionNo === asset.sourceVersionNo) || s.versions[s.versions.length - 1];
  if (!version) return null;
  return (
    <div className="source-script">
      <details>
        <summary className="small">
          來源腳本：{version.payload?.title || s.topic}（第 {version.versionNo} 版）・審核時對照影片內容
        </summary>
        <Beats payload={version.payload} evidenceByCode={new Map(s.evidence.map((e) => [e.code, e]))} />
      </details>
      {!locked ? (
        <Button size="sm" icon="film" onClick={() => setMaking(true)}>
          用腳本重新製作
        </Button>
      ) : null}
      {making ? (
        <ShortMaker
          script={s}
          version={version}
          courseId={courseId}
          courseTitle={courseTitle}
          replaceAsset={asset}
          onClose={() => setMaking(false)}
          onDone={() => {
            setMaking(false);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

const CHECKLIST = ['內容與腳本、證據一致，沒有錯誤觀念', '聲音清楚、音量正常', '畫面與字卡清晰、沒有錯字', '片頭或說明已揭露使用 AI 生成', '影片中人物的肖像／聲音已取得同意'];

function StepIndicator({ step }) {
  const steps = ['預覽影片', '逐項檢查', '審核決定'];
  return (
    <ol className="steps">
      {steps.map((label, i) => (
        <li key={label} className={i + 1 === step ? 'current' : i + 1 < step ? 'done' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
          <span className="step-no">{i + 1 < step ? <Icon name="check" size={13} /> : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function AssetReview({ asset, onDone }) {
  const [step, setStep] = useState(1);
  const [checked, setChecked] = useState([]);
  const [reasons, setReasons] = useState({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const decide = async (decision) => {
    const list = Object.entries(reasons)
      .filter(([, v]) => v.on)
      .map(([code, v]) => ({ code, note: v.note?.trim() || undefined }));
    if (decision === 'reject' && !list.length) return toast('請至少選擇一個退回原因', 'critical');
    setBusy(true);
    try {
      await api.shorts.review(asset.id, { decision, generationVersion: asset.generationVersion, reasons: decision === 'reject' ? list : undefined });
      toast(decision === 'approve' ? '已核准，可以發布' : '已退回');
      onDone();
    } catch (e) {
      toast(e.message, 'critical');
      if (['SHORT_ASSET_REVIEW_STALE', 'SHORT_ASSET_REVIEW_CONFLICT'].includes(e.code)) onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <StepIndicator step={step} />
      {step === 1 ? (
        <>
          <p className="muted">請完整觀看第 {asset.generationVersion} 版影片。</p>
          <div>
            <Button variant="primary" onClick={() => setStep(2)}>
              已看完，下一步
            </Button>
          </div>
        </>
      ) : step === 2 ? (
        <>
          <ul className="checklist">
            {CHECKLIST.map((item) => (
              <li key={item}>
                <label className="check">
                  <input type="checkbox" checked={checked.includes(item)} onChange={(e) => setChecked(e.target.checked ? [...checked, item] : checked.filter((c) => c !== item))} />
                  {item}
                </label>
              </li>
            ))}
          </ul>
          <div className="row">
            <Button variant="ghost" onClick={() => setStep(1)}>
              上一步
            </Button>
            <Button variant="primary" onClick={() => setStep(3)}>
              下一步
            </Button>
          </div>
        </>
      ) : (
        <>
          {checked.length < CHECKLIST.length ? <Alert tone="warning">尚有 {CHECKLIST.length - checked.length} 項未勾選，建議退回並註明原因。</Alert> : null}
          <fieldset className="reasons">
            <legend className="small muted">退回原因（退回時必填，可附說明）</legend>
            {Object.entries(REVIEW_REASON_LABELS).map(([code, label]) => (
              <div key={code} className="reason">
                <label className="check">
                  <input type="checkbox" checked={Boolean(reasons[code]?.on)} onChange={(e) => setReasons({ ...reasons, [code]: { ...reasons[code], on: e.target.checked } })} />
                  {label}
                </label>
                {reasons[code]?.on ? (
                  <input className="input input-sm" maxLength={300} placeholder="說明（選填）" value={reasons[code]?.note || ''} onChange={(e) => setReasons({ ...reasons, [code]: { ...reasons[code], note: e.target.value } })} />
                ) : null}
              </div>
            ))}
          </fieldset>
          <div className="row">
            <Button variant="ghost" onClick={() => setStep(2)}>
              上一步
            </Button>
            <Button variant="danger" icon="x" loading={busy} onClick={() => decide('reject')}>
              退回
            </Button>
            <Button variant="primary" icon="check" loading={busy} disabled={checked.length < CHECKLIST.length} onClick={() => decide('approve')}>
              核准
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function AssetDetail({ asset, onChanged, youtubeEnabled, scriptsEnabled, courseId, courseTitle }) {
  const [privacy, setPrivacy] = useState('unlisted');
  const [destination, setDestination] = useState('youtube');
  const toYoutube = youtubeEnabled && destination === 'youtube';
  const [busy, setBusy] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const run = async (key, fn, message) => {
    setBusy(key);
    try {
      await fn();
      toast(message);
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(null);
    }
  };
  const locked = ['published', 'archived'].includes(asset.status);
  return (
    <div className="asset-detail">
      <div className="asset-preview">
        <AssetPreview asset={asset} />
      </div>
      <div className="stack">
        <div className="row wrap">
          <Badge status={asset.status} label={ASSET_STATUS_LABELS[asset.status]} />
          <Badge status={asset.reviewStatus} label={`第 ${asset.generationVersion} 版・${REVIEW_STATUS_LABELS[asset.reviewStatus]}`} />
          {asset.youtubeUrl ? (
            <a className="link small" href={asset.youtubeUrl} target="_blank" rel="noreferrer">
              YouTube <Icon name="external" size={12} />
            </a>
          ) : null}
          {asset.status === 'published' && asset.publishedTo === 'site' ? <span className="small muted">已發布到站內短影片牆</span> : null}
        </div>
        {asset.reviewStatus === 'rejected' && asset.reviewReasons?.length ? (
          <Alert tone="warning">
            退回原因：
            {asset.reviewReasons.map((r) => `${REVIEW_REASON_LABELS[r.code] || r.code}${r.note ? `（${r.note}）` : ''}`).join('、')}
            。請更換檔案後重新審核。
          </Alert>
        ) : null}
        {asset.status === 'archived' ? <Alert tone="info">已封存：{asset.archiveReason}</Alert> : null}
        {scriptsEnabled && asset.sourceScriptId ? <SourceScript asset={asset} courseId={courseId} courseTitle={courseTitle} locked={locked} onChanged={onChanged} /> : null}
        {asset.reviewStatus === 'pending' && !locked ? <AssetReview key={asset.generationVersion} asset={asset} onDone={onChanged} /> : null}
        {asset.reviewStatus === 'approved' && asset.status === 'ready' ? (
          <div className="stack">
            {youtubeEnabled ? (
              <select className="input" value={destination} onChange={(e) => setDestination(e.target.value)} aria-label="發布到哪裡">
                <option value="youtube">短影片牆＋上傳 YouTube</option>
                <option value="site">只發布到站內短影片牆</option>
              </select>
            ) : (
              <Alert tone="info">沒有設定 YouTube 上傳，所以會發布到站內的「短影片牆」：學生在網站上觀看，影片從這台伺服器播放。</Alert>
            )}
            <div className="row">
              {toYoutube ? (
                <select className="input" value={privacy} onChange={(e) => setPrivacy(e.target.value)} aria-label="YouTube 隱私設定">
                  <option value="unlisted">YouTube 不公開（僅限連結）</option>
                  <option value="public">YouTube 公開</option>
                </select>
              ) : null}
              <Button
                variant="primary"
                icon="upload"
                loading={busy === 'publish'}
                onClick={() =>
                  run(
                    'publish',
                    () => api.shorts.publish(asset.id, { generationVersion: asset.generationVersion, destination: toYoutube ? 'youtube' : 'site', ...(toYoutube ? { privacyStatus: privacy } : {}) }),
                    toYoutube ? '已發布到短影片牆並上傳 YouTube' : '已發布到站內短影片牆',
                  )
                }
              >
                發布到短影片牆
              </Button>
            </div>
          </div>
        ) : null}
        <div className="row wrap">
          {!locked ? (
            <label className="btn btn-secondary btn-sm file-btn">
              {busy === 'replace' ? <span className="spinner spinner-sm" /> : <Icon name="upload" size={15} />}
              <span>更換檔案（新版本）</span>
              <input type="file" accept={SHORT_FILE_TYPES} hidden onChange={(e) => e.target.files[0] && run('replace', () => api.shorts.replaceFile(asset.id, e.target.files[0]), '已更換檔案，請重新審核')} />
            </label>
          ) : null}
          {asset.status === 'archived' ? (
            <Button size="sm" icon="refresh" loading={busy === 'unarchive'} onClick={() => run('unarchive', () => api.shorts.unarchive(asset.id), '已解除封存')}>
              解除封存
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              icon="archive"
              onClick={async () => {
                if (!(await confirm({ title: '封存短影片', message: asset.youtubeUrl ? '封存後會從短影片牆移除，YouTube 影片會轉為私人。' : '封存後會從短影片牆移除，之後可以解除封存。', confirmText: '封存' }))) return;
                run('archive', () => api.shorts.archive(asset.id, '教師封存'), '已封存');
              }}
            >
              封存
            </Button>
          )}
        </div>
        {asset.reviewHistory?.length ? (
          <details>
            <summary className="small">審核紀錄（{asset.reviewHistory.length}）</summary>
            <ul className="small muted">
              {asset.reviewHistory.map((h, i) => (
                <li key={i}>
                  第 {h.generationVersion} 版 {REVIEW_STATUS_LABELS[h.status]}・{formatDateTime(h.reviewedAt)}
                  {h.reasons?.length ? `：${h.reasons.map((r) => REVIEW_REASON_LABELS[r.code] || r.code).join('、')}` : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function UploadAssetModal({ open, onClose, courseId, scripts, onCreated }) {
  const [form, setForm] = useState({ file: null, title: '', description: '', scriptId: '', aiDisclosureConfirmed: false, consentConfirmed: false });
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const submit = async (event) => {
    event.preventDefault();
    if (!form.file) return setError('請選擇影片檔');
    if (!form.aiDisclosureConfirmed || !form.consentConfirmed) return setError('請勾選 AI 生成揭露與肖像／聲音使用同意');
    setError(null);
    setProgress(0);
    try {
      const asset = await api.courses.createShort(courseId, form, setProgress);
      setForm({ file: null, title: '', description: '', scriptId: '', aiDisclosureConfirmed: false, consentConfirmed: false });
      onCreated(asset);
    } catch (e) {
      setError(e.message);
    } finally {
      setProgress(null);
    }
  };
  return (
    <Modal
      open={open}
      title="上傳短影片成品"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="asset-form" loading={progress !== null}>
            {progress !== null ? `上傳中 ${Math.round(progress * 100)}%` : '上傳'}
          </Button>
        </>
      }
    >
      <form id="asset-form" className="stack" onSubmit={submit}>
        <Field label="影片檔（直式 9:16，MP4 / MOV / MKV / WebM）" required hint="自己拍攝或剪輯的影片。也可以在已核准的腳本按「用腳本製作影片」，直接在網頁上產生。">
          {(id) => <FileDrop id={id} accept={SHORT_FILE_TYPES} icon="film" files={form.file} hint="直式 9:16" onFiles={(file) => setForm((f) => ({ ...f, file }))} />}
        </Field>
        <Field label="來源腳本" hint="只列出已核准的腳本；選擇後標題預設為腳本標題">
          {(id) => (
            <select id={id} className="input" value={form.scriptId} onChange={(e) => setForm({ ...form, scriptId: e.target.value })}>
              <option value="">不指定</option>
              {scripts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.topic}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="標題" required={!form.scriptId}>
          {(id) => <input id={id} className="input" maxLength={100} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <Field label="說明">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={4000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.aiDisclosureConfirmed} onChange={(e) => setForm({ ...form, aiDisclosureConfirmed: e.target.checked })} />
          影片已揭露使用 AI 生成內容
        </label>
        <label className="check">
          <input type="checkbox" checked={form.consentConfirmed} onChange={(e) => setForm({ ...form, consentConfirmed: e.target.checked })} />
          影片中出現的人物肖像與聲音已取得使用同意
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

function AssetsTab({ courseId, courseTitle, scriptsEnabled, youtubeEnabled }) {
  const assets = useAsync(() => api.courses.shorts(courseId), [courseId]);
  const approved = useAsync(() => (scriptsEnabled ? api.courses.scripts(courseId, { status: 'approved' }) : Promise.resolve([])), [courseId, scriptsEnabled]);
  // ?asset= opens the short just made from a script.
  const assetParam = useQueryParam('asset');
  const [selected, setSelected] = useState(assetParam);
  const [open, setOpen] = useState(false);
  const list = assets.data || [];
  const current = list.find((a) => a.id === selected) || null;

  return (
    <div className="stack-lg">
      <Card
        title="短影片成品"
        actions={
          <Button variant="primary" icon="upload" onClick={() => setOpen(true)}>
            上傳成品
          </Button>
        }
      >
        <ErrorBox error={assets.error} onRetry={assets.reload} />
        {assets.loading ? (
          <Spinner />
        ) : !list.length ? (
          <Empty icon="film" title="還沒有短影片" />
        ) : (
          <ul className="asset-list">
            {list.map((a) => (
              <li key={a.id}>
                <button type="button" className={`script-item${a.id === selected ? ' active' : ''}`} onClick={() => setSelected(a.id === selected ? null : a.id)} aria-expanded={a.id === selected}>
                  <span>
                    <strong>{a.title}</strong>
                    <span className="muted small"> ・第 {a.generationVersion} 版</span>
                  </span>
                  <span className="row">
                    <Badge status={a.reviewStatus} label={REVIEW_STATUS_LABELS[a.reviewStatus]} />
                    <Badge status={a.status} label={ASSET_STATUS_LABELS[a.status]} />
                  </span>
                </button>
                {a.id === selected && current ? (
                  <AssetDetail asset={current} youtubeEnabled={youtubeEnabled} scriptsEnabled={scriptsEnabled} courseId={courseId} courseTitle={courseTitle} onChanged={() => assets.reload({ silent: true })} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <UploadAssetModal
        open={open}
        onClose={() => setOpen(false)}
        courseId={courseId}
        scripts={approved.data || []}
        onCreated={(asset) => {
          setOpen(false);
          setSelected(asset.id);
          assets.reload({ silent: true });
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ page */

export function ShortsStudio() {
  useDocumentTitle('短影片工作室');
  const config = usePublicConfig();
  const courses = useAsync(() => api.courses.list(), []);
  const courseParam = useQueryParam('course');
  const tabParam = useQueryParam('tab');
  const scriptParam = useQueryParam('script');
  const courseId = courseParam || courses.data?.[0]?.id || null;
  const scriptsEnabled = Boolean(config?.shortScriptsEnabled);
  const tab = tabParam || (scriptsEnabled ? 'topics' : 'assets');
  const courseTitle = courses.data?.find((c) => c.id === courseId)?.title || '';
  const openMadeShort = (asset) => {
    setQueryParam('script', null);
    setQueryParam('tab', 'assets');
    setQueryParam('asset', asset.id);
  };

  if (courses.loading || !config) return <Spinner />;
  return (
    <>
      <PageHeader
        title="短影片工作室"
        subtitle="學生常問的問題 → 有課程影片佐證的八段腳本 → 用腳本製作直式影片（或自己拍攝上傳）→ 審核後發布到短影片牆"
        actions={
          courses.data?.length ? (
            <select className="input" value={courseId || ''} onChange={(e) => setQueryParam('course', e.target.value)} aria-label="選擇課程">
              {courses.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          ) : null
        }
      />
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {!courseId ? (
        <Empty icon="book" title="請先建立課程" />
      ) : (
        <>
          {!scriptsEnabled ? <Alert tone="info">腳本自動化功能未啟用（SHORT_SCRIPT_AUTOMATION_ENABLED），目前只能上傳與審核短影片成品。</Alert> : null}
          <Tabs
            value={tab}
            onChange={(value) => {
              setQueryParam('script', null);
              setQueryParam('asset', null);
              setQueryParam('tab', value);
            }}
            tabs={[
              ...(scriptsEnabled
                ? [
                    { value: 'topics', label: '候選主題', icon: 'sparkle' },
                    { value: 'scripts', label: '腳本', icon: 'list' },
                  ]
                : []),
              { value: 'assets', label: '短影片成品', icon: 'film' },
            ]}
          />
          {tab === 'topics' && scriptsEnabled ? (
            <TopicsTab
              key={courseId}
              courseId={courseId}
              onCreated={(id) => {
                setQueryParam('tab', 'scripts');
                setQueryParam('script', id);
              }}
            />
          ) : null}
          {tab === 'scripts' && scriptsEnabled ? (
            <ScriptsTab key={courseId} courseId={courseId} courseTitle={courseTitle} selectedId={scriptParam} onSelect={(id) => setQueryParam('script', id)} onMade={openMadeShort} />
          ) : null}
          {tab === 'assets' ? <AssetsTab key={courseId} courseId={courseId} courseTitle={courseTitle} scriptsEnabled={scriptsEnabled} youtubeEnabled={Boolean(config.youtubeUploadEnabled)} /> : null}
        </>
      )}
    </>
  );
}
