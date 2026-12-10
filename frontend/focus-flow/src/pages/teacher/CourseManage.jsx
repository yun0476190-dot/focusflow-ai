import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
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
import { Alert, Badge, Button, Card, Empty, ErrorBox, Field, Meter, Modal, PageHeader, Spinner, Tabs, useConfirm, useToast } from '../../components/ui.jsx';
import { CourseFormFields, useTeachers } from './Courses.jsx';
import { AnnouncementsTab, JoinCodeCard, RatingsTab, TranscriptEditor } from './CourseExtras.jsx';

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

function EditVideoModal({ video, onClose, onSaved }) {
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
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

function VideosTab({ courseId, videos, onChanged }) {
  const [editing, setEditing] = useState(null);
  const [transcriptOf, setTranscriptOf] = useState(null);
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
        <table className="table">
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
                <td className="muted">{video.week ? `W${video.week}${video.lesson ? `-${video.lesson}` : ''}` : '—'}</td>
                <td>
                  <strong>{video.title}</strong>
                  <div className="muted small">
                    {SOURCE_LABELS[video.sourceType] || video.sourceType}
                    {video.fileSize ? ` · ${formatBytes(video.fileSize)}` : ''}
                    {video.hasSubtitle ? ' · 附字幕' : ''}
                    {video.mounted ? ' · 掛載自其他課程' : ''}
                  </div>
                </td>
                <td>
                  <Badge status={video.processing.status} label={PROCESSING_LABELS[video.processing.status]} />
                  {video.processing.status === 'failed' && video.processing.errorMessage ? <div className="small text-critical">{video.processing.errorMessage}</div> : null}
                  {video.processing.status === 'processing' && video.processing.startedAt ? <div className="muted small">開始於 {formatRelative(video.processing.startedAt)}</div> : null}
                </td>
                <td className="muted">{video.durationSec ? formatSeconds(video.durationSec) : '—'}</td>
                <td>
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
                    {video.processing.status === 'failed' && !video.mounted ? (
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
      <EditVideoModal
        video={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          toast('已更新影片');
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
      await api.courses.uploadVideo(courseId, form, setProgress);
      toast(form.subtitle ? '已上傳，將依字幕建立逐字稿' : '已上傳，開始語音辨識');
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
    <Card title="上傳影片檔" subtitle={`MP4 / MOV / WebM / MKV，單檔 ≤ ${maxMb || 500} MB`}>
      <form className="stack" onSubmit={submit}>
        <Field label="影片檔" required>
          {(id) => (
            <input
              id={id}
              type="file"
              className="input"
              accept="video/*,.mkv"
              onChange={(e) => {
                const file = e.target.files[0] || null;
                setForm((f) => ({ ...f, file, title: f.title || (file ? file.name.replace(/\.[^.]+$/, '') : '') }));
              }}
            />
          )}
        </Field>
        <Field label="字幕檔（選填）" hint="附上 .srt / .vtt 字幕會直接使用字幕建立逐字稿，省去語音辨識時間">
          {(id) => <input id={id} type="file" className="input" accept=".srt,.vtt" onChange={(e) => setForm({ ...form, subtitle: e.target.files[0] || null })} />}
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
      toast(form.subtitle ? '已加入，將依字幕建立逐字稿' : '已加入，開始下載音訊並轉錄');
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
        <Field label="字幕檔（選填）" hint="附上 .srt / .vtt 字幕會直接用字幕建立逐字稿，不必下載影片與語音辨識；線上免費主機只能用這種方式處理">
          {(id) => <input id={id} type="file" className="input" accept=".srt,.vtt" onChange={(e) => setForm({ ...form, subtitle: e.target.files[0] || null })} />}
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
        <input
          type="file"
          className="input"
          accept="video/*,.mkv"
          multiple
          aria-label="選擇多個影片檔"
          onChange={(e) => {
            const chosen = [...e.target.files];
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

function FaqTab({ courseId }) {
  const faqs = useAsync(() => api.courses.faqs(courseId), [courseId]);
  const toast = useToast();
  const confirm = useConfirm();
  const clear = async () => {
    if (!(await confirm({ title: '清除 FAQ 快取', message: '清除後相同問題會重新檢索並產生回答。確定清除？', confirmText: '清除' }))) return;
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
      title="常見問題快取"
      subtitle="完全相同或語意極相近（≥0.95）的問題直接回覆快取答案；影片更新時會自動清除"
      actions={
        faqs.data?.length ? (
          <Button variant="danger" size="sm" icon="trash" onClick={clear}>
            全部清除
          </Button>
        ) : null
      }
    >
      <ErrorBox error={faqs.error} onRetry={faqs.reload} />
      {faqs.loading ? (
        <Spinner />
      ) : !faqs.data?.length ? (
        <Empty icon="chat" title="目前沒有快取" />
      ) : (
        <ul className="faq-list">
          {faqs.data.map((faq) => (
            <li key={faq.id}>
              <details>
                <summary>
                  <span className="faq-q">{faq.question}</span>
                  <span className="muted small">命中 {faq.hitCount} 次</span>
                  {!faq.current ? <Badge tone="warning" label="設定已變更，將不再使用" /> : null}
                </summary>
                <p className="prewrap">{faq.answer}</p>
                <p className="muted small">最後回答 {formatDateTime(faq.lastAnsweredAt)}</p>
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

/* ------------------------------------------------------------------ page */

export function CourseManage({ courseId, user }) {
  const isAdmin = user.role === 'admin';
  const listPath = isAdmin ? '/admin/courses' : '/courses';
  const course = useAsync(() => api.courses.get(courseId), [courseId]);
  const videos = useAsync(() => api.courses.videos(courseId), [courseId]);
  const tab = useQueryParam('tab') || 'videos';
  useDocumentTitle(course.data?.title);

  if (course.loading) return <Spinner />;
  if (course.error) return <ErrorBox error={course.error} onRetry={course.reload} />;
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
          { value: 'ratings', label: '回答評價', icon: 'thumbUp' },
          { value: 'announcements', label: '公告', icon: 'megaphone' },
          { value: 'faq', label: 'FAQ 快取', icon: 'chat' },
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
      {tab === 'ratings' ? <RatingsTab courseId={courseId} videos={list} /> : null}
      {tab === 'announcements' ? <AnnouncementsTab course={c} /> : null}
      {tab === 'faq' ? <FaqTab courseId={courseId} /> : null}
      {tab === 'settings' ? <SettingsTab course={c} isAdmin={isAdmin} listPath={listPath} onSaved={() => course.reload({ silent: true })} /> : null}
    </>
  );
}
