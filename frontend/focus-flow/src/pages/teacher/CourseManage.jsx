import { useEffect, useId, useState } from 'react';
import { api } from '../../lib/api.js';
import { Markdown } from '../../components/Markdown.jsx';
import { useAsync, useDocumentTitle, useInterval, usePublicConfig } from '../../lib/hooks.js';
import { Link, navigate, setQueryParam, useQueryParam } from '../../lib/router.jsx';
import {
  BATCH_STATUS_LABELS,
  COURSE_STATUS_LABELS,
  formatBytes,
  formatDate,
  formatDateTime,
  formatRelative,
  formatSeconds,
  PROCESSING_LABELS,
} from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Alert, Badge, Button, Card, Empty, ErrorBox, Field, FileDrop, LoadError, Meter, Modal, PageHeader, Spinner, Tabs, useConfirm, useToast } from '../../components/ui.jsx';
import { CourseFormFields, useTeachers } from './Courses.jsx';
import { forgetSandbox } from '../../lib/sandbox.js';
import { AnnouncementsTab, JoinCodeCard, RatingsTab, StudentQuestionsTab, TranscriptEditor } from './CourseExtras.jsx';
import { OutlineEditor, QuizzesTab } from './QuizManage.jsx';
import { DiscussionBoard } from '../student/DiscussionBoard.jsx';

const SOURCE_LABELS = { upload: '上傳', youtube: 'YouTube', external_url: '外部網址' };
const isBusy = (v) => ['queued', 'processing'].includes(v.processing?.status);

function ProgressBar({ value }) {
  return (
    <div className="upload-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <div style={{ width: `${Math.round(value * 100)}%` }} />
      <span>{Math.round(value * 100)}%</span>
    </div>
  );
}

/* ------------------------------------------------------------------ videos */

function EditVideoModal({ video, onClose, onSaved, onRestoreFile }) {
  const [form, setForm] = useState({ title: video?.title || '', week: video?.week ?? '', lesson: video?.lesson ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => setForm({ title: video?.title || '', week: video?.week ?? '', lesson: video?.lesson ?? '' }), [video]);
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.videos.update(video.id, {
        title: form.title.trim(),
        week: form.week === '' ? null : Number(form.week),
        lesson: form.lesson === '' ? null : Number(form.lesson),
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={Boolean(video)}
      title="編輯影片"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="video-form" loading={busy}>
            儲存
          </Button>
        </>
      }
    >
      <form id="video-form" className="stack" onSubmit={save}>
        <Field label="標題" required>
          {(id) => <input id={id} className="input" maxLength={200} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <div className="grid-2">
          <Field label="週次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.week} onChange={(e) => setForm({ ...form, week: e.target.value })} />}
          </Field>
          <Field label="堂次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.lesson} onChange={(e) => setForm({ ...form, lesson: e.target.value })} />}
          </Field>
        </div>
        <p className="muted small">修改標題會清除此課程的常見問題快取，讓之後的回答引用新標題。</p>
        {video?.fileMissing ? (
          <Alert tone="warning">
            <div className="stack">
              <span>這支影片缺少影片檔，學生只看得到逐字稿。</span>
              <div>
                <Button size="sm" icon="upload" onClick={() => onRestoreFile(video)}>
                  補上影片檔
                </Button>
              </div>
            </div>
          </Alert>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

/**
 * 補上影片檔: the hosting plan wipes its disk on each deploy, and lessons uploaded before files
 * were kept in the database lost theirs. Uploading the file again keeps the lesson's transcript,
 * chapters, quizzes, notes and discussions.
 */
function RestoreFileModal({ video, onClose, onRestored }) {
  const config = usePublicConfig();
  const maxMb = config?.maxVideoSizeMb;
  const [form, setForm] = useState({ file: null, subtitle: null });
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    setForm({ file: null, subtitle: null });
    setError(null);
  }, [video]);
  const submit = async (event) => {
    event.preventDefault();
    if (!form.file) return setError('請選擇影片檔');
    if (maxMb && form.file.size > maxMb * 1024 * 1024) return setError(`影片不可超過 ${maxMb} MB`);
    setError(null);
    setProgress(0);
    try {
      onRestored(await api.videos.restoreFile(video.id, form, setProgress));
    } catch (e) {
      setError(e.message);
    } finally {
      setProgress(null);
    }
  };
  return (
    <Modal
      open={Boolean(video)}
      title="補上影片檔"
      onClose={progress === null ? onClose : () => {}}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={progress !== null}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="restore-file-form" icon="upload" loading={progress !== null}>
            上傳
          </Button>
        </>
      }
    >
      <form id="restore-file-form" className="stack" onSubmit={submit}>
        <p>
          為「{video?.title}」重新上傳影片檔。逐字稿、章節、測驗、筆記與討論都會保留。
          {video?.fileName ? (
            <>
              {' '}原本的檔案是 <strong>{video.fileName}</strong>
              {video.fileSize ? `（${formatBytes(video.fileSize)}）` : ''}。
            </>
          ) : null}
        </p>
        <Field label="影片檔" required>
          {(id) => (
            <FileDrop id={id} accept="video/*,.mkv" icon="video" files={form.file} hint={`MP4 / MOV / MKV，單檔 ≤ ${maxMb || 500} MB`} onFiles={(file) => setForm((f) => ({ ...f, file }))} />
          )}
        </Field>
        <Field label="字幕檔（選填）" hint="之後要重新處理這支影片時才會用到">
          {(id) => <FileDrop id={id} compact accept=".srt,.vtt" icon="list" files={form.subtitle} hint=".srt / .vtt" onFiles={(subtitle) => setForm((f) => ({ ...f, subtitle }))} />}
        </Field>
        <p className="muted small">最好用原本的檔案。換成重新匯出的版本也可以，但逐字稿和章節不會重新產生。</p>
        {progress !== null ? <ProgressBar value={progress} /> : null}
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

function VideosTab({ courseId, videos, onChanged }) {
  const [editing, setEditing] = useState(null);
  const [transcriptOf, setTranscriptOf] = useState(null);
  const [outlineOf, setOutlineOf] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const list = videos.data || [];

  useInterval(() => videos.reload({ silent: true }), list.some(isBusy) ? 5000 : null);

  const act = async (video, fn, message) => {
    setBusyId(video.id);
    try {
      await fn();
      if (message) toast(message);
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (video) => {
    if (video.mounted) {
      if (!(await confirm({ title: '取消掛載', message: `從本課程移除「${video.title}」？原課程中的影片不受影響。`, confirmText: '取消掛載' }))) return;
      return act(video, () => api.courses.detach(courseId, video.id), '已取消掛載');
    }
    if (!(await confirm({ title: '刪除影片', message: `確定刪除「${video.title}」？影片檔、逐字稿片段與相關通知都會刪除，且無法復原。`, danger: true, confirmText: '刪除' }))) return;
    return act(video, () => api.videos.remove(video.id), '影片已刪除');
  };

  if (videos.loading && !videos.data) return <Spinner />;
  if (!list.length) return <Empty icon="video" title="尚未加入影片" action={<Button variant="primary" icon="upload" onClick={() => setQueryParam('tab', 'upload')}>上傳影片</Button>} />;
  return (
    <>
      <div className="table-wrap card">
        <table className="table table-stack">
          <thead>
            <tr>
              <th>週次</th>
              <th>影片</th>
              <th>處理狀態</th>
              <th>長度</th>
              <th>YouTube</th>
              <th className="actions-col">操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((video) => (
              <tr key={video.id}>
                <td className="muted" data-label="週次">{video.week ? `W${video.week}${video.lesson ? `-${video.lesson}` : ''}` : '—'}</td>
                <td className="stack-primary">
                  <strong>{video.title}</strong>
                  <div className="muted small">
                    {SOURCE_LABELS[video.sourceType] || video.sourceType}
                    {video.fileSize ? ` · ${formatBytes(video.fileSize)}` : ''}
                    {video.hasSubtitle ? ' · 附字幕' : ''}
                    {video.mounted ? ' · 掛載自其他課程' : ''}
                  </div>
                  {video.fileMissing ? <div className="small text-warning">缺少影片檔：學生只看得到逐字稿</div> : null}
                </td>
                <td data-label="處理狀態">
                  <Badge status={video.processing.status} label={PROCESSING_LABELS[video.processing.status]} />
                  {video.processing.status === 'failed' && video.processing.errorMessage ? <div className="small text-critical">{video.processing.errorMessage}</div> : null}
                  {video.processing.status === 'processing' && video.processing.startedAt ? <div className="muted small">開始於 {formatRelative(video.processing.startedAt)}</div> : null}
                </td>
                <td className="muted" data-label="長度">{video.durationSec ? formatSeconds(video.durationSec) : '—'}</td>
                <td data-label="YouTube">
                  {video.youtubeVideoId ? (
                    <a className="link" href={`https://www.youtube.com/watch?v=${video.youtubeVideoId}`} target="_blank" rel="noreferrer">
                      已上傳
                    </a>
                  ) : video.youtubeUpload?.status === 'failed' ? (
                    <span className="small text-critical" title={video.youtubeUpload.error || ''}>
                      上傳失敗
                    </span>
                  ) : video.youtubeUpload?.status === 'uploading' ? (
                    <span className="muted small">上傳中</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="actions-col">
                  <div className="row-actions">
                    {video.fileMissing && !video.mounted && !isBusy(video) ? (
                      <Button size="sm" icon="upload" onClick={() => setRestoring(video)}>
                        補上影片檔
                      </Button>
                    ) : null}
                    {video.processing.status === 'failed' && !video.mounted && !video.fileMissing ? (
                      <Button size="sm" icon="refresh" loading={busyId === video.id} onClick={() => act(video, () => api.videos.retry(video.id), '已重新排入處理')}>
                        重試
                      </Button>
                    ) : null}
                    {video.youtubeUpload?.status === 'failed' && video.youtubeUpload.retrySafe && !video.mounted ? (
                      <Button size="sm" icon="upload" onClick={() => act(video, () => api.videos.retryYoutube(video.id), '已重新上傳至 YouTube')}>
                        重傳 YT
                      </Button>
                    ) : null}
                    {video.processing.status === 'completed' && !video.mounted ? (
                      <Button size="sm" variant="ghost" icon="list" onClick={() => setTranscriptOf(video)} aria-label={`修正「${video.title}」的逐字稿`} title="修正逐字稿">
                        逐字稿
                      </Button>
                    ) : null}
                    {video.processing.status === 'completed' && !video.mounted ? (
                      <Button size="sm" variant="ghost" icon="playlist" onClick={() => setOutlineOf(video)} aria-label={`編輯「${video.title}」的章節與重點`} title="章節與重點">
                        章節
                      </Button>
                    ) : null}
                    {!video.mounted ? <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(video)} aria-label="編輯" title="編輯" /> : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={video.mounted ? 'x' : 'trash'}
                      disabled={isBusy(video) && !video.mounted}
                      title={isBusy(video) ? '處理中的影片不能刪除' : video.mounted ? '取消掛載' : '刪除'}
                      aria-label={video.mounted ? '取消掛載' : '刪除'}
                      onClick={() => remove(video)}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TranscriptEditor video={transcriptOf} onClose={() => setTranscriptOf(null)} />
      <OutlineEditor video={outlineOf} onClose={() => setOutlineOf(null)} />
      <EditVideoModal
        video={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          toast('已更新影片');
          onChanged();
        }}
        onRestoreFile={(video) => {
          setEditing(null);
          setRestoring(video);
        }}
      />
      <RestoreFileModal
        video={restoring}
        onClose={() => setRestoring(null)}
        onRestored={(video) => {
          setRestoring(null);
          toast(
            video.processing.status === 'queued'
              ? '已補上影片檔，重新處理中'
              : video.sameContent === false
                ? '已補上影片檔（和原檔內容不同，逐字稿沿用原本的）'
                : '已補上影片檔',
          );
          onChanged();
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ upload */

function SingleUpload({ courseId, maxMb, onDone }) {
  const [form, setForm] = useState({ file: null, subtitle: null, title: '', week: '', lesson: '' });
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const toast = useToast();
  const submit = async (event) => {
    event.preventDefault();
    if (!form.file) return setError('請選擇影片檔');
    if (maxMb && form.file.size > maxMb * 1024 * 1024) return setError(`影片不可超過 ${maxMb} MB`);
    setError(null);
    setProgress(0);
    try {
      const video = await api.courses.uploadVideo(courseId, form, setProgress);
      if (video.restored) toast(`已找回「${video.title}」的影片檔，原本的逐字稿與測驗都保留`);
      else toast(form.subtitle ? '已上傳，將依字幕建立逐字稿' : '已上傳，開始語音辨識');
      setForm({ file: null, subtitle: null, title: '', week: '', lesson: '' });
      event.target.reset();
      onDone();
    } catch (e) {
      setError(e.code === 'DUPLICATE_VIDEO' ? `${e.message}（此課程已有相同檔案）` : e.message);
    } finally {
      setProgress(null);
    }
  };
  return (
    <Card title="上傳影片檔" subtitle="上傳後會自動轉成逐字稿並建立 AI 索引，完成後學生就能提問">
      <form className="stack" onSubmit={submit}>
        <Field label="影片檔" required>
          {(id) => (
            <FileDrop
              id={id}
              accept="video/*,.mkv"
              icon="video"
              files={form.file}
              hint={`MP4 / MOV / WebM / MKV，單檔 ≤ ${maxMb || 500} MB`}
              onFiles={(file) => setForm((f) => ({ ...f, file, title: f.title || (file ? file.name.replace(/\.[^.]+$/, '') : '') }))}
            />
          )}
        </Field>
        <Field label="字幕檔（選填）" hint="附上 .srt / .vtt 字幕會直接使用字幕建立逐字稿，省去語音辨識時間">
          {(id) => <FileDrop id={id} compact accept=".srt,.vtt" icon="list" files={form.subtitle} hint=".srt / .vtt" onFiles={(subtitle) => setForm((f) => ({ ...f, subtitle }))} />}
        </Field>
        <Field label="標題">
          {(id) => <input id={id} className="input" maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <div className="grid-2">
          <Field label="週次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.week} onChange={(e) => setForm({ ...form, week: e.target.value })} />}
          </Field>
          <Field label="堂次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.lesson} onChange={(e) => setForm({ ...form, lesson: e.target.value })} />}
          </Field>
        </div>
        {progress !== null ? <ProgressBar value={progress} /> : null}
        {error ? <p className="form-error">{error}</p> : null}
        <div>
          <Button variant="primary" type="submit" icon="upload" loading={progress !== null}>
            上傳
          </Button>
        </div>
      </form>
    </Card>
  );
}

function LinkVideo({ courseId, onDone }) {
  const empty = { url: '', subtitle: null, title: '', week: '', lesson: '' };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.courses.linkVideo(
        courseId,
        {
          url: form.url.trim(),
          title: form.title.trim() || undefined,
          week: form.week === '' ? undefined : Number(form.week),
          lesson: form.lesson === '' ? undefined : Number(form.lesson),
        },
        form.subtitle,
      );
      toast(form.subtitle ? '已加入，將依字幕建立逐字稿' : '已加入，開始產生逐字稿');
      setForm(empty);
      event.target.reset();
      onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="以網址新增" subtitle="YouTube 連結或可直接下載的影片網址">
      <form className="stack" onSubmit={submit}>
        <Field label="網址" required>
          {(id) => <input id={id} className="input" type="url" required placeholder="https://youtu.be/..." value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />}
        </Field>
        <Field label="字幕檔（選填）" hint="沒附字幕時由 AI 聽影片產生逐字稿（只支援公開影片）；附上 .srt / .vtt 字幕會直接用字幕，比較快也比較準">
          {(id) => <FileDrop id={id} compact accept=".srt,.vtt" icon="list" files={form.subtitle} hint=".srt / .vtt" onFiles={(subtitle) => setForm((f) => ({ ...f, subtitle }))} />}
        </Field>
        <Field label="標題">
          {(id) => <input id={id} className="input" maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <div className="grid-2">
          <Field label="週次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.week} onChange={(e) => setForm({ ...form, week: e.target.value })} />}
          </Field>
          <Field label="堂次">
            {(id) => <input id={id} className="input" type="number" min={0} value={form.lesson} onChange={(e) => setForm({ ...form, lesson: e.target.value })} />}
          </Field>
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        <div>
          <Button variant="primary" type="submit" icon="link" loading={busy}>
            新增
          </Button>
        </div>
      </form>
    </Card>
  );
}

function BatchView({ batch, onRetry, retrying }) {
  const s = batch.summary;
  return (
    <div className="batch">
      <div className="row wrap">
        <Badge status={batch.status} label={BATCH_STATUS_LABELS[batch.status] || batch.status} />
        <span className="muted small">
          {batch.batchId} · {formatDateTime(batch.createdAt)}
        </span>
        <span className="small">
          完成 {s.completed}／處理中 {s.queued + s.processing}／失敗 {s.failed + s.uploadFailed}
          {s.duplicate ? `／重複 ${s.duplicate}` : ''}
        </span>
        {s.failed > 0 && !['processing', 'creating'].includes(batch.status) ? (
          <Button size="sm" icon="refresh" loading={retrying} onClick={onRetry}>
            重試失敗項目
          </Button>
        ) : null}
      </div>
      <ul className="batch-items">
        {batch.items.map((item) => {
          const status = item.uploadStatus !== 'uploaded' ? item.uploadStatus : item.processing?.status || 'queued';
          const label = item.uploadStatus === 'duplicate' ? '重複檔案' : item.uploadStatus === 'failed' ? '上傳失敗' : PROCESSING_LABELS[status];
          return (
            <li key={item.itemId}>
              <span className="clamp-1">{item.title || item.originalName}</span>
              <Badge status={item.uploadStatus === 'duplicate' ? 'neutral' : status} label={label} />
              {item.errorMessage || item.processing?.errorMessage ? <span className="small text-critical">{item.errorMessage || item.processing.errorMessage}</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BatchUpload({ courseId, maxFiles, onDone }) {
  const [files, setFiles] = useState([]);
  const [titles, setTitles] = useState([]);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [active, setActive] = useState(null);
  const [retrying, setRetrying] = useState(false);
  const recent = useAsync(() => api.courses.batches(courseId), [courseId]);
  const toast = useToast();

  const watching = active && ['creating', 'processing'].includes(active.status);
  useInterval(async () => {
    try {
      const next = await api.batches.get(active.batchId);
      setActive(next);
      if (!['creating', 'processing'].includes(next.status)) {
        onDone();
        recent.reload({ silent: true });
      }
    } catch {
      /* keep polling */
    }
  }, watching ? 3000 : null);

  const submit = async (event) => {
    event.preventDefault();
    if (!files.length) return setError('請選擇影片檔');
    if (files.length > maxFiles) return setError(`一次最多 ${maxFiles} 個檔案`);
    setError(null);
    setProgress(0);
    try {
      const batch = await api.courses.createBatch(courseId, files, titles, setProgress);
      setActive(batch);
      setFiles([]);
      setTitles([]);
      event.target.reset();
      toast(`已建立批次（${batch.summary.uploaded} 支上傳成功）`);
      onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setProgress(null);
    }
  };

  const retry = async (batch) => {
    setRetrying(true);
    try {
      setActive(await api.batches.retry(batch.batchId));
      toast('已重新排入處理');
      onDone();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Card title="批次上傳" subtitle={`一次最多 ${maxFiles} 支，依序處理；處理狀態每 3 秒更新`}>
      <form className="stack" onSubmit={submit}>
        <FileDrop
          accept="video/*,.mkv"
          multiple
          icon="video"
          aria-label="選擇多個影片檔"
          files={files}
          hint="可一次選取多個檔案（MP4 / MOV / WebM / MKV）"
          onFiles={(chosen) => {
            setFiles(chosen);
            setTitles(chosen.map((f) => f.name.replace(/\.[^.]+$/, '')));
          }}
        />
        {files.length ? (
          <ol className="batch-titles">
            {files.map((file, i) => (
              <li key={`${file.name}-${i}`}>
                <input className="input input-sm" value={titles[i] || ''} maxLength={200} aria-label={`第 ${i + 1} 支影片標題`} onChange={(e) => setTitles(titles.map((t, j) => (j === i ? e.target.value : t)))} />
                <span className="muted small">{formatBytes(file.size)}</span>
              </li>
            ))}
          </ol>
        ) : null}
        {progress !== null ? <ProgressBar value={progress} /> : null}
        {error ? <p className="form-error">{error}</p> : null}
        <div>
          <Button variant="primary" type="submit" icon="upload" loading={progress !== null} disabled={!files.length}>
            上傳 {files.length ? `${files.length} 支影片` : ''}
          </Button>
        </div>
      </form>
      {active ? <BatchView batch={active} onRetry={() => retry(active)} retrying={retrying} /> : null}
      {recent.data?.length ? (
        <details className="recent-batches">
          <summary>最近的批次（{recent.data.length}）</summary>
          {recent.data
            .filter((b) => b.batchId !== active?.batchId)
            .map((b) => (
              <BatchView key={b.batchId} batch={b} onRetry={() => retry(b)} retrying={retrying} />
            ))}
        </details>
      ) : null}
    </Card>
  );
}

function MountVideos({ courseId, onDone }) {
  const mountable = useAsync(() => api.courses.mountable(courseId), [courseId]);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const attach = async (video) => {
    setBusyId(video.id);
    try {
      await api.courses.attach(courseId, video.id);
      toast('已掛載到本課程');
      mountable.reload({ silent: true });
      onDone();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusyId(null);
    }
  };
  return (
    <Card title="從其他課程掛載" subtitle="共用已處理完成的影片，不需重新上傳或轉錄">
      {mountable.loading ? (
        <Spinner />
      ) : !mountable.data?.length ? (
        <p className="muted">沒有可掛載的影片。</p>
      ) : (
        <ul className="mount-list">
          {mountable.data.map((video) => (
            <li key={video.id}>
              <div>
                <strong>{video.title}</strong>
                <div className="muted small">{video.courseTitle}</div>
              </div>
              {video.mounted ? (
                <Badge tone="good" label="已掛載" />
              ) : (
                <Button size="sm" icon="plus" loading={busyId === video.id} onClick={() => attach(video)}>
                  掛載
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function UploadTab({ courseId, onChanged }) {
  const config = usePublicConfig();
  return (
    <div className="grid-2 gap-lg align-start">
      <div className="stack-lg">
        <SingleUpload courseId={courseId} maxMb={config?.maxVideoSizeMb} onDone={onChanged} />
        <LinkVideo courseId={courseId} onDone={onChanged} />
      </div>
      <div className="stack-lg">
        <BatchUpload courseId={courseId} maxFiles={config?.maxBatchFiles || 10} onDone={onChanged} />
        <MountVideos courseId={courseId} onDone={onChanged} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ students */

function StudentsTab({ course, onCourseChanged }) {
  const courseId = course.id;
  const enrollments = useAsync(() => api.courses.enrollments(courseId), [courseId]);
  const [exporting, setExporting] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [importing, setImporting] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const active = (enrollments.data || []).filter((e) => e.status === 'active');

  const add = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.courses.enroll(courseId, email.trim());
      toast('已加入學生');
      setEmail('');
      enrollments.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };

  const importCsv = async (file) => {
    if (!file) return;
    setImporting(true);
    try {
      const result = await api.courses.importStudents(courseId, file);
      setImportResult(result);
      enrollments.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setImporting(false);
    }
  };

  const revoke = async (enrollment) => {
    if (!(await confirm({ title: '移除學生', message: `將「${enrollment.student?.name}」移出本課程？學生將無法再觀看影片或提問。`, danger: true, confirmText: '移除' }))) return;
    try {
      await api.courses.revoke(courseId, enrollment.studentId);
      toast('已移除');
      enrollments.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      toast(`已下載 ${await api.courses.exportStudents(courseId)}`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="stack-lg">
      <JoinCodeCard course={course} onChanged={onCourseChanged} />
      <div className="grid-2 gap-lg">
        <Card title="以 Email 加入">
          <form className="row" onSubmit={add}>
            <input className="input grow" type="email" required placeholder="student@example.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="學生 Email" />
            <Button variant="primary" type="submit" icon="plus" loading={busy}>
              加入
            </Button>
          </form>
          <p className="muted small">學生需先自行註冊帳號。</p>
        </Card>
        <Card title="CSV 匯入名單" subtitle="欄位：姓名, Email, 學號；尚未註冊者會建立帳號，初始密碼為學號">
          <label className="btn btn-secondary file-btn">
            {importing ? <span className="spinner spinner-sm" /> : <Icon name="upload" />}
            <span>選擇 CSV 檔</span>
            <input type="file" accept=".csv,text/csv" hidden onChange={(e) => importCsv(e.target.files[0])} />
          </label>
          {importResult ? (
            <div className="import-result">
              <p>
                新建帳號 {importResult.summary.created}、加入課程 {importResult.summary.enrolled}、略過 {importResult.summary.skipped}
              </p>
              {importResult.skipped.length ? (
                <ul className="small muted">
                  {importResult.skipped.slice(0, 20).map((s) => (
                    <li key={`${s.row}-${s.email}`}>
                      第 {s.row} 列 {s.email || ''}：{s.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </Card>
      </div>
      <Card
        title={`修課學生（${active.length}）`}
        actions={
          active.length ? (
            <Button size="sm" icon="download" loading={exporting} onClick={exportCsv}>
              匯出學習進度 CSV
            </Button>
          ) : null
        }
      >
        <ErrorBox error={enrollments.error} onRetry={enrollments.reload} />
        {enrollments.loading ? (
          <Spinner />
        ) : !active.length ? (
          <Empty icon="users" title="尚無學生" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>學生</th>
                  <th>進度</th>
                  <th>加入日期</th>
                  <th className="actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {active.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <strong>{e.student?.name || '(已刪除)'}</strong>
                      <div className="muted small">
                        {e.student?.email}
                        {e.student && !e.student.isActive ? ' · 已停用' : ''}
                      </div>
                    </td>
                    <td className="cell-meter">
                      <Meter value={e.progress} label="進度" />
                    </td>
                    <td className="muted">{formatDate(e.enrolledAt)}</td>
                    <td className="actions-col">
                      <Button size="sm" variant="ghost" icon="x" onClick={() => revoke(e)}>
                        移除
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ FAQ */

/** One wording per line; the server drops blanks, repeats and the question itself. */
const aliasLines = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const FAQ_STATES = [
  [false, '公開', '列在學生的「常見問題」，學生問到這題（換個說法也算）時 AI 助教直接回覆這個答案。'],
  [true, '撤下', '學生的「常見問題」看不到這題，AI 助教也不會用它回答；答案和其他問法都會保留，之後改回「公開」就恢復。'],
];

/** Rewrite an answer (cached or certified); saving marks it teacher-certified. */
function FaqEditModal({ courseId, faq, onClose, onSaved }) {
  const creating = !faq.id;
  const [question, setQuestion] = useState(faq.question || '');
  const [answer, setAnswer] = useState(faq.answer || '');
  const [aliases, setAliases] = useState((faq.aliases || []).join('\n'));
  // 撤下 / 恢復 is part of editing: only a certified answer has the 狀態 field.
  const [withdrawn, setWithdrawn] = useState(Boolean(faq.withdrawn));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  const statusLabel = useId();
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { answer: answer.trim(), aliases: aliasLines(aliases) };
      if (creating) await api.courses.createFaq(courseId, { question: question.trim(), ...body });
      else await api.courses.updateFaq(courseId, faq.id, faq.certified ? { ...body, withdrawn } : body);
      const changed = faq.certified && withdrawn !== Boolean(faq.withdrawn);
      toast(!changed ? '已儲存為老師認證答案' : withdrawn ? '已撤下，學生看不到這題了' : '已恢復公開，學生又看得到這題了');
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      wide
      title={creating ? '新增老師認證答案' : faq.certified ? '修改老師認證答案' : '改寫並認證答案'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" type="submit" form="faq-edit-form" loading={busy}>
            儲存
          </Button>
        </>
      }
    >
      <form id="faq-edit-form" className="stack" onSubmit={save}>
        <Field label="問題" required hint={creating ? '學生問同一題時（換個說法也算，例如「期中考範圍是什麼」也會找到「期中考考哪些範圍？」），AI 助教直接回覆你的答案' : null}>
          {(id) => <input id={id} className="input" maxLength={500} required readOnly={!creating} value={question} onChange={(e) => setQuestion(e.target.value)} />}
        </Field>
        {faq.certified ? (
          <div className="field">
            <label id={statusLabel}>狀態</label>
            <div className="segmented" role="radiogroup" aria-labelledby={statusLabel}>
              {FAQ_STATES.map(([value, label]) => (
                <button key={label} type="button" role="radio" aria-checked={withdrawn === value} className={withdrawn === value ? 'active' : ''} onClick={() => setWithdrawn(value)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="field-hint">{FAQ_STATES.find(([value]) => value === withdrawn)[2]}</div>
          </div>
        ) : null}
        <Field label="其他問法（選填）" hint="一行一個，最多 10 個。用在說法差很多、但其實是同一題的時候，例如「期中考會考到第幾講？」">
          {(id) => <textarea id={id} className="input" rows={3} value={aliases} onChange={(e) => setAliases(e.target.value)} />}
        </Field>
        <Field label="答案" required hint="支援 Markdown（條列、粗體、程式碼區塊）">
          {(id) => <textarea id={id} className="input" rows={8} maxLength={4000} required value={answer} onChange={(e) => setAnswer(e.target.value)} />}
        </Field>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

function FaqTab({ courseId }) {
  const faqs = useAsync(() => api.courses.faqs(courseId), [courseId]);
  const [editing, setEditing] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const remove = async (faq) => {
    if (!(await confirm({ title: '刪除答案', message: `刪除「${faq.question}」的${faq.certified ? '老師認證答案' : '快取'}？`, danger: true, confirmText: '刪除' }))) return;
    try {
      await api.courses.deleteFaq(courseId, faq.id);
      toast('已刪除');
      faqs.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };
  const clear = async () => {
    if (!(await confirm({ title: '清除 FAQ 快取', message: '清除後相同問題會重新檢索並產生回答（老師認證答案會保留）。確定清除？', confirmText: '清除' }))) return;
    try {
      const result = await api.courses.clearFaqs(courseId);
      toast(`已清除 ${result.deleted ?? ''} 筆`.trim());
      faqs.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };
  return (
    <Card
      title="常見問題與老師認證答案"
      subtitle="老師認證答案：學生問到同一題（換個說法、或符合「其他問法」也算）時直接回覆，不扣學生的 AI 次數，也會列在學生課程頁的「常見問題」；會一直保留，優先於 AI 的回答；不想用了可以在「修改」把狀態改成「撤下」（答案保留，改回「公開」就恢復）。AI 產生的快取只回覆完全相同或語意極相近的問題，影片更新時自動清除。"
      actions={
        <div className="row">
          <Button size="sm" icon="plus" onClick={() => setEditing({})}>
            新增老師答案
          </Button>
          {faqs.data?.some((f) => !f.certified) ? (
            <Button variant="danger" size="sm" icon="trash" onClick={clear}>
              清除快取
            </Button>
          ) : null}
        </div>
      }
    >
      {editing ? (
        <FaqEditModal
          courseId={courseId}
          faq={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            faqs.reload({ silent: true });
          }}
        />
      ) : null}
      <ErrorBox error={faqs.error} onRetry={faqs.reload} />
      {faqs.loading ? (
        <Spinner />
      ) : !faqs.data?.length ? (
        <Empty icon="chat" title="目前沒有快取或老師答案">
          可以先把常被問、但影片沒講的事（考試範圍、作業規定）寫成老師答案。
        </Empty>
      ) : (
        <ul className="faq-list">
          {faqs.data.map((faq) => (
            <li key={faq.id}>
              <details>
                <summary>
                  {faq.certified ? <Badge tone={faq.withdrawn ? 'warning' : 'good'} label={faq.withdrawn ? '已撤下' : '老師認證'} /> : null}
                  <span className="faq-q">{faq.question}</span>
                  {faq.aliases?.length ? <span className="muted small">另有 {faq.aliases.length} 個問法</span> : null}
                  <span className="muted small">命中 {faq.hitCount} 次</span>
                  {!faq.current ? <Badge tone="warning" label="設定已變更，將不再使用" /> : null}
                </summary>
                {faq.aliases?.length ? <p className="muted small">其他問法：{faq.aliases.join('、')}</p> : null}
                <Markdown className="answer-md" text={faq.answer} />
                <div className="row spread">
                  <p className="muted small">
                    {faq.withdrawn
                      ? `撤下於 ${formatDateTime(faq.withdrawnAt)}，學生看不到，AI 助教也不會用`
                      : faq.certified
                        ? `認證於 ${formatDateTime(faq.certifiedAt)}`
                        : `最後回答 ${formatDateTime(faq.lastAnsweredAt)}`}
                  </p>
                  <div className="row">
                    <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(faq)}>
                      {faq.certified ? '修改' : '改寫並認證'}
                    </Button>
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => remove(faq)} aria-label={`刪除 ${faq.question}`} title="刪除" />
                  </div>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ settings */

function SettingsTab({ course, onSaved, isAdmin, listPath }) {
  const [form, setForm] = useState({ title: course.title, description: course.description, status: course.status, teacherId: course.teacherId });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const teachers = useTeachers(isAdmin);
  const toast = useToast();
  const confirm = useConfirm();

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { title: form.title.trim(), description: form.description.trim(), status: form.status };
      if (isAdmin && form.teacherId !== course.teacherId) body.teacherId = form.teacherId;
      await api.courses.update(course.id, body);
      toast('已儲存');
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: '刪除課程',
      message: `確定刪除「${course.title}」？課程影片、逐字稿、對話與修課名單都會刪除（提問紀錄保留供統計），此動作無法復原。`,
      danger: true,
      confirmText: '永久刪除',
    });
    if (!ok) return;
    try {
      await api.courses.remove(course.id);
      toast('課程已刪除');
      navigate(listPath);
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  return (
    <div className="stack-lg narrow">
      <Card title="課程資訊">
        <form className="stack" onSubmit={save}>
          <CourseFormFields form={form} setForm={setForm} teachers={isAdmin ? teachers.data || [] : null} />
          {form.status !== 'published' && course.status === 'published' ? <Alert tone="warning">取消發布後學生將看不到此課程，LINE 上選擇此課程的學生需要重新選課。</Alert> : null}
          {error ? <p className="form-error">{error}</p> : null}
          <div>
            <Button variant="primary" type="submit" loading={busy}>
              儲存
            </Button>
          </div>
        </form>
      </Card>
      <AiSettingsCard course={course} onSaved={onSaved} />
      <SandboxSettingsCard course={course} onSaved={onSaved} />
      <Card title="危險區域">
        <div className="row spread">
          <p className="muted">刪除課程與其所有影片。處理中的影片需等待完成後才能刪除。</p>
          <Button variant="danger" icon="trash" onClick={remove}>
            刪除課程
          </Button>
        </div>
      </Card>
    </div>
  );
}

function AiSettingsCard({ course, onSaved }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const toggle = async (event) => {
    const aiGeneralAnswers = event.target.checked;
    setBusy(true);
    try {
      await api.courses.update(course.id, { aiGeneralAnswers });
      toast(aiGeneralAnswers ? '已開啟：影片沒講的課程問題也會回答' : '已關閉：只根據影片內容回答');
      onSaved();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="AI 助教">
      <label className="check">
        <input type="checkbox" role="switch" className="switch" checked={course.aiGeneralAnswers !== false} disabled={busy} onChange={toggle} />
        <span>
          影片沒講、但屬於這門課的問題，AI 可以用一般知識回答
          <span className="muted small block">回答開頭會註明「課程影片沒有提到」，並標示「一般知識」。關閉後只根據影片內容回答；與課程無關或課務問題（考試、作業）一律不回答，學生可以按「問老師」轉給你。</span>
        </span>
      </label>
    </Card>
  );
}

const SAMPLE_SETUP = [
  'CREATE TABLE 學生 (',
  '  學號 TEXT PRIMARY KEY,',
  '  姓名 TEXT NOT NULL,',
  '  系所 TEXT',
  ');',
  "INSERT INTO 學生 VALUES ('S001', '王小明', '資工系'), ('S002', '李小華', '資管系');",
].join('\n');

/** 程式練習: the sample database students and the AI's answers run SQL on, and Python. */
function SandboxSettingsCard({ course, onSaved }) {
  const stored = useAsync(() => api.courses.sandbox(course.id), [course.id]);
  const [form, setForm] = useState(null);
  const [check, setCheck] = useState(null); // { tables } | { error }
  const [busy, setBusy] = useState(null); // 'check' | 'save'
  const toast = useToast();

  useEffect(() => {
    if (stored.data && !form) setForm({ sqlEnabled: stored.data.sqlEnabled, pythonEnabled: stored.data.pythonEnabled, sqlSetup: stored.data.sqlSetup || '' });
  }, [stored.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (stored.loading || !form) return <Card title="程式練習">{stored.error ? <ErrorBox error={stored.error} onRetry={stored.reload} /> : <Spinner />}</Card>;

  const set = (patch) => {
    setForm((current) => ({ ...current, ...patch }));
    if (patch.sqlSetup !== undefined) setCheck(null);
  };
  const runCheck = async () => {
    setBusy('check');
    try {
      setCheck(await api.courses.checkSandbox(course.id, form.sqlSetup));
    } catch (e) {
      setCheck({ error: e.message });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    try {
      await api.courses.update(course.id, { sandbox: form });
      forgetSandbox(course.id);
      toast('程式練習設定已儲存');
      stored.reload({ silent: true });
      onSaved();
    } catch (e) {
      if (e.code === 'SANDBOX_SETUP_FAILED') setCheck({ error: e.message });
      toast(e.message, 'critical');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="程式練習" subtitle="學生在課程頁的「程式練習」直接執行程式；AI 助教回答裡的 SQL 也會在範例資料庫實際執行，結果附在回答下方。">
      <div className="stack">
        <label className="check">
          <input type="checkbox" checked={form.sqlEnabled} onChange={(e) => set({ sqlEnabled: e.target.checked })} />
          <span>
            SQL 練習（SQLite）
            <span className="muted small block">每位學生在自己的瀏覽器裡有一份範例資料庫，改壞了可以重設，不會影響別人。</span>
          </span>
        </label>
        {form.sqlEnabled ? (
          <Field label="範例資料庫（建立資料表與資料的 SQL）" hint="儲存前會實際執行一次；學生和 AI 都看得到資料表與欄位。">
            {(id) => (
              <textarea
                id={id}
                className="input mono"
                rows={10}
                spellCheck={false}
                value={form.sqlSetup}
                placeholder={SAMPLE_SETUP}
                onChange={(e) => set({ sqlSetup: e.target.value })}
              />
            )}
          </Field>
        ) : null}
        {form.sqlEnabled ? (
          <div className="row">
            <Button onClick={runCheck} loading={busy === 'check'} disabled={!form.sqlSetup.trim()}>
              試跑 SQL
            </Button>
            {!form.sqlSetup.trim() ? (
              <Button variant="ghost" onClick={() => set({ sqlSetup: SAMPLE_SETUP })}>
                放入範例
              </Button>
            ) : null}
          </div>
        ) : null}
        {check?.error ? <Alert tone="critical">{check.error}</Alert> : null}
        {check?.tables ? (
          <Alert tone="good">
            可以執行：{check.tables.length ? check.tables.map((t) => `${t.name}（${t.columns.length} 欄、${t.rowCount} 筆）`).join('、') : '沒有建立資料表'}
          </Alert>
        ) : null}
        <label className="check">
          <input type="checkbox" checked={form.pythonEnabled} onChange={(e) => set({ pythonEnabled: e.target.checked })} />
          <span>
            Python 練習
            <span className="muted small block">在學生的瀏覽器執行（第一次約下載 12 MB），只有標準函式庫。</span>
          </span>
        </label>
        <div className="row">
          <Button variant="primary" onClick={save} loading={busy === 'save'}>
            儲存
          </Button>
        </div>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ page */

export function CourseManage({ courseId, user }) {
  const isAdmin = user.role === 'admin';
  const listPath = isAdmin ? '/admin/courses' : '/courses';
  const course = useAsync(() => api.courses.get(courseId), [courseId]);
  const videos = useAsync(() => api.courses.videos(courseId), [courseId]);
  const tab = useQueryParam('tab') || 'videos';
  const openQuestions = useAsync(() => api.courses.teacherQuestions(courseId, { status: 'open' }), [courseId]);
  useDocumentTitle(course.data?.title);

  if (course.loading) return <Spinner />;
  if (course.error) {
    return (
      <LoadError
        error={course.error}
        onRetry={course.reload}
        missingTitle="找不到這門課"
        missingText="這門課可能已被刪除，或不是你授課的課程。"
        action={
          <Link to={listPath} className="btn btn-primary">
            回課程列表
          </Link>
        }
      />
    );
  }
  const c = course.data;
  const list = videos.data || [];
  const processing = list.filter(isBusy).length;

  return (
    <>
      <PageHeader
        title={c.title}
        subtitle={
          <span className="row">
            <Badge status={c.status} label={COURSE_STATUS_LABELS[c.status]} />
            {c.teacher ? <span className="muted small">授課：{c.teacher.name}</span> : null}
          </span>
        }
        back={
          <Link to={listPath} className="back-link">
            ← 課程列表
          </Link>
        }
        actions={
          <>
            <Link to={`/?course=${c.id}`} className="btn btn-ghost">
              <Icon name="chart" /> 分析
            </Link>
            <Link to={`/courses/${c.id}?view=study`} className="btn btn-secondary">
              <Icon name="play" /> 預覽學習頁
            </Link>
          </>
        }
      />
      {c.status !== 'published' ? <Alert tone="info">課程尚未發布，學生目前看不到。可在「設定」中發布。</Alert> : null}
      <Tabs
        value={tab}
        onChange={(value) => setQueryParam('tab', value === 'videos' ? null : value)}
        tabs={[
          { value: 'videos', label: '影片', icon: 'video', count: list.length },
          { value: 'upload', label: '上傳', icon: 'upload' },
          { value: 'students', label: '學生', icon: 'users', count: c.studentCount ?? undefined },
          { value: 'questions', label: '學生提問', icon: 'chat', count: openQuestions.data?.open || undefined },
          { value: 'quizzes', label: '測驗', icon: 'quiz' },
          { value: 'discuss', label: '討論區', icon: 'forum' },
          { value: 'ratings', label: '回答評價', icon: 'thumbUp' },
          { value: 'announcements', label: '公告', icon: 'megaphone' },
          { value: 'faq', label: '常見問題', icon: 'list' },
          { value: 'settings', label: '設定', icon: 'settings' },
        ]}
      />
      {processing ? (
        <p className="muted small pad-y">
          <span className="spinner spinner-sm" /> {processing} 支影片處理中，完成後會通知修課學生
        </p>
      ) : null}
      {tab === 'videos' ? <VideosTab courseId={courseId} videos={videos} onChanged={() => videos.reload({ silent: true })} /> : null}
      {tab === 'upload' ? <UploadTab courseId={courseId} onChanged={() => videos.reload({ silent: true })} /> : null}
      {tab === 'students' ? <StudentsTab course={c} onCourseChanged={() => course.reload({ silent: true })} /> : null}
      {tab === 'questions' ? <StudentQuestionsTab courseId={courseId} onChanged={() => openQuestions.reload({ silent: true })} /> : null}
      {tab === 'quizzes' ? <QuizzesTab courseId={courseId} course={c} videos={list} /> : null}
      {tab === 'discuss' ? (
        <div className="card discuss-card">
          <DiscussionBoard courseId={courseId} onJump={(source) => navigate(`/courses/${courseId}?view=study&video=${source.videoId}`)} />
        </div>
      ) : null}
      {tab === 'ratings' ? <RatingsTab courseId={courseId} videos={list} /> : null}
      {tab === 'announcements' ? <AnnouncementsTab course={c} /> : null}
      {tab === 'faq' ? <FaqTab courseId={courseId} /> : null}
      {tab === 'settings' ? <SettingsTab course={c} isAdmin={isAdmin} listPath={listPath} onSaved={() => course.reload({ silent: true })} /> : null}
    </>
  );
}
