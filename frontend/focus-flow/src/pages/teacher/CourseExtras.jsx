import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { Markdown } from '../../components/Markdown.jsx';
import { useAsync } from '../../lib/hooks.js';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Link } from '../../lib/router.jsx';
import { Alert, Badge, Button, Card, CopyButton, Empty, ErrorBox, Field, Modal, Spinner, useConfirm, useToast } from '../../components/ui.jsx';

const faqNote = (count) => (count ? `，並清除 ${count} 筆 FAQ 快取` : '');

/* ------------------------------------------------------------------ transcript editor */

function SegmentRow({ segment, editing, highlight, onEdit, onCancel, onSave }) {
  const [draft, setDraft] = useState(segment.text);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (editing) setDraft(segment.text);
  }, [editing, segment.text]);
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await onSave(draft);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={`segment${editing ? ' editing' : ''}${highlight ? ' focus' : ''}`} data-segment={segment.segmentId}>
      <span className="timestamp">{formatSeconds(segment.startSec)}</span>
      {editing ? (
        <form className="segment-form" onSubmit={save}>
          <textarea className="input" rows={3} maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`${formatSeconds(segment.startSec)} 的逐字稿`} autoFocus />
          <div className="row">
            <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!draft.trim()}>
              儲存
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        <>
          <span className="segment-text">{segment.text}</span>
          {segment.edited ? <Badge tone="info" label="已修正" /> : null}
          <Button size="sm" variant="ghost" icon="edit" onClick={onEdit} aria-label={`修改 ${formatSeconds(segment.startSec)} 的逐字稿`} title="修改" />
        </>
      )}
    </li>
  );
}

/**
 * Lets the teacher fix what speech recognition got wrong. Each save re-embeds the segment on
 * the server and clears the FAQ cache, so the next AI answer already uses the fixed text.
 */
export function TranscriptEditor({ video, focusSegmentId, onClose }) {
  const open = Boolean(video);
  const transcript = useAsync(() => (video ? api.videos.transcript(video.id) : Promise.resolve(null)), [video?.id]);
  const [editingId, setEditingId] = useState(null);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [replacing, setReplacing] = useState(false);
  const list = useRef(null);
  const toast = useToast();
  const confirm = useConfirm();
  const segments = useMemo(() => transcript.data?.segments || [], [transcript.data]);
  const term = find.trim();
  const shown = term ? segments.filter((s) => s.text.includes(term)) : segments;

  useEffect(() => {
    setEditingId(focusSegmentId || null);
    setFind('');
    setReplace('');
  }, [video?.id, focusSegmentId]);

  useEffect(() => {
    if (!focusSegmentId || !segments.length) return;
    const node = list.current?.querySelector(`[data-segment="${CSS.escape(focusSegmentId)}"]`);
    node?.scrollIntoView({ block: 'center' });
  }, [focusSegmentId, segments.length]);

  const patchSegments = (updated) => {
    const byId = new Map(updated.map((s) => [s.segmentId, s]));
    transcript.setData((data) => (data ? { ...data, segments: data.segments.map((s) => byId.get(s.segmentId) || s) } : data));
  };

  const saveSegment = async (segment, text) => {
    try {
      const result = await api.videos.updateSegment(video.id, segment.segmentId, text.trim());
      patchSegments([result.segment]);
      setEditingId(null);
      toast(result.changed ? `已更新逐字稿${faqNote(result.faqCleared)}` : '內容沒有變更');
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const replaceAll = async (event) => {
    event.preventDefault();
    if (!term) return;
    const ok = await confirm({
      title: '全部取代',
      message: `把 ${shown.length} 段中的「${term}」改成「${replace.trim() || '（刪除）'}」？AI 之後會用修正後的內容回答。`,
      confirmText: '取代',
    });
    if (!ok) return;
    setReplacing(true);
    try {
      const result = await api.videos.replaceInTranscript(video.id, term, replace.trim());
      patchSegments(result.segments);
      toast(result.replaced ? `已取代 ${result.replaced} 段${faqNote(result.faqCleared)}` : '沒有找到要取代的文字');
      setFind(replace.trim());
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setReplacing(false);
    }
  };

  return (
    <Modal open={open} title={video ? `修正逐字稿：${video.title}` : '修正逐字稿'} onClose={onClose} wide>
      <div className="stack">
        <p className="muted small">語音辨識的錯字會讓 AI 找不到正確片段。修改後系統會重新建立該段的向量，並清除用到這支影片的課程 FAQ 快取。</p>
        <form className="replace-bar" onSubmit={replaceAll}>
          <input className="input" type="search" placeholder="尋找文字（例如：外來建）" value={find} onChange={(e) => setFind(e.target.value)} aria-label="尋找文字" />
          <input className="input" placeholder="取代為（例如：外來鍵）" value={replace} onChange={(e) => setReplace(e.target.value)} aria-label="取代為" />
          <Button type="submit" icon="refresh" loading={replacing} disabled={!term || !shown.length}>
            全部取代
          </Button>
        </form>
        {term ? <p className="muted small">符合 {shown.length} 段</p> : null}
        <ErrorBox error={transcript.error} onRetry={transcript.reload} />
        {transcript.loading ? (
          <Spinner label="載入逐字稿…" />
        ) : !segments.length ? (
          <Empty icon="list" title="此影片沒有逐字稿" />
        ) : (
          <ol className="segment-list" ref={list}>
            {shown.map((segment) => (
              <SegmentRow
                key={segment.segmentId}
                segment={segment}
                highlight={segment.segmentId === focusSegmentId}
                editing={editingId === segment.segmentId}
                onEdit={() => setEditingId(segment.segmentId)}
                onCancel={() => setEditingId(null)}
                onSave={(text) => saveSegment(segment, text)}
              />
            ))}
          </ol>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ answer ratings */

const RATING_FILTERS = [
  ['down', '沒幫助'],
  ['up', '有幫助'],
  ['', '全部'],
];

export function RatingsTab({ courseId, videos }) {
  const [filter, setFilter] = useState('down');
  const ratings = useAsync(() => api.courses.ratings(courseId, { value: filter || undefined }), [courseId, filter]);
  const [editor, setEditor] = useState(null);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const videoById = new Map((videos || []).map((v) => [v.id, v]));
  const summary = ratings.data?.summary;

  const dropFaq = async (item) => {
    const ok = await confirm({ title: '移除快取答案', message: `之後再有人問「${item.question}」，系統會重新檢索逐字稿並產生新的回答。`, confirmText: '移除' });
    if (!ok) return;
    try {
      await api.courses.deleteFaq(courseId, item.faqId);
      toast('已移除這筆快取答案');
      ratings.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
      ratings.reload({ silent: true });
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      toast(`已下載 ${await api.courses.exportQuestions(courseId)}`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Card
        title="學生對 AI 回答的評價"
        subtitle="被評為「沒幫助」的回答，常是逐字稿有錯字或教材沒講到。點出處旁的「修正逐字稿」即可直接修改。"
        actions={
          <Button size="sm" icon="download" loading={exporting} onClick={exportCsv}>
            匯出提問紀錄 CSV
          </Button>
        }
      >
        <div className="row wrap">
          {summary ? (
            <span className="rating-summary">
              <Icon name="thumbUp" size={15} /> 有幫助 {summary.up}
              <Icon name="thumbDown" size={15} /> 沒幫助 {summary.down}
            </span>
          ) : null}
          <div className="segmented" role="group" aria-label="篩選評價">
            {RATING_FILTERS.map(([value, label]) => (
              <button key={value || 'all'} type="button" className={filter === value ? 'active' : ''} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </Card>
      <ErrorBox error={ratings.error} onRetry={ratings.reload} />
      {ratings.loading && !ratings.data ? (
        <Spinner />
      ) : !ratings.data?.items.length ? (
        <Empty icon="chat" title={filter === 'down' ? '目前沒有被評為沒幫助的回答' : '目前沒有評價'}>學生在 AI 助教的回答下方按 👍／👎 後會出現在這裡。</Empty>
      ) : (
        <ul className="rating-list">
          {ratings.data.items.map((item) => (
            <li key={item.id} className="card rating-item">
              <div className="rating-head">
                <Badge tone={item.rating.value === 'down' ? 'critical' : 'good'} label={item.rating.value === 'down' ? '沒幫助' : '有幫助'} />
                <strong className="grow">{item.question}</strong>
                <span className="muted small">
                  {item.student?.name || '(已刪除)'}・{formatDateTime(item.rating.ratedAt)}
                </span>
              </div>
              {item.rating.comment ? <blockquote className="rating-comment">{item.rating.comment}</blockquote> : null}
              <details>
                <summary className="muted small">AI 的回答{item.fromCache ? '（來自 FAQ 快取）' : ''}</summary>
                {item.answer ? <Markdown className="answer-md" text={item.answer} /> : <p>—</p>}
              </details>
              {item.sources.length ? (
                <ul className="rating-sources">
                  {item.sources.map((s) => (
                    <li key={`${s.videoId}-${s.segmentId}`}>
                      <span className="citation static">
                        <Icon name="play" size={13} />
                        <span className="citation-title">{s.videoTitle || '課程影片'}</span>
                        <span className="timestamp">{formatSeconds(s.startSec)}</span>
                      </span>
                      <span className="muted small clamp-1 grow">{s.transcript}</span>
                      <Button size="sm" icon="edit" onClick={() => setEditor({ video: videoById.get(s.videoId) || { id: s.videoId, title: s.videoTitle }, segmentId: s.segmentId })}>
                        修正逐字稿
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">沒有引用影片片段（資料不足）：可能需要補充教材或影片。</p>
              )}
              {item.faqId ? (
                <div className="row">
                  <Button size="sm" variant="ghost" icon="trash" onClick={() => dropFaq(item)}>
                    移除這筆快取答案
                  </Button>
                  <span className="muted small">這個問題目前會直接回覆上面的答案</span>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <TranscriptEditor video={editor?.video} focusSegmentId={editor?.segmentId} onClose={() => setEditor(null)} />
    </>
  );
}

/* ------------------------------------------------------------------ announcements */

export function AnnouncementsTab({ course }) {
  const list = useAsync(() => api.courses.announcements(course.id), [course.id]);
  const empty = { title: '', content: '', urgent: false };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const published = course.status === 'published';

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api.courses.createAnnouncement(course.id, { title: form.title.trim(), content: form.content.trim(), urgent: form.urgent });
      toast(`已發布，通知 ${created.recipientCount} 位學生`);
      setForm(empty);
      list.reload({ silent: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async (item) => {
    const ok = await confirm({ title: '撤回公告', message: `撤回「${item.title}」？學生收到的通知也會一併移除。`, danger: true, confirmText: '撤回' });
    if (!ok) return;
    try {
      await api.courses.deleteAnnouncement(course.id, item.id);
      toast('已撤回公告');
      list.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  return (
    <div className="grid-2 gap-lg align-start">
      <Card title="發布課程公告" subtitle="只會通知這門課的修課學生；學生在通知鈴與課程頁的「課程公告」都看得到">
        {!published ? <Alert tone="warning">課程尚未發布，學生看不到公告。請先在「設定」中發布課程。</Alert> : null}
        <form className="stack" onSubmit={submit}>
          <Field label="標題" required>
            {(id) => <input id={id} className="input" maxLength={120} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
          </Field>
          <Field label="內容" required>
            {(id) => <textarea id={id} className="input" rows={5} maxLength={2000} required value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={form.urgent} onChange={(e) => setForm({ ...form, urgent: e.target.checked })} />
            標示為重要（通知會以醒目樣式顯示）
          </label>
          {error ? <p className="form-error">{error}</p> : null}
          <div>
            <Button variant="primary" type="submit" icon="megaphone" loading={busy} disabled={!published}>
              發布並通知學生
            </Button>
          </div>
        </form>
      </Card>
      <Card title="已發布的公告">
        <ErrorBox error={list.error} onRetry={list.reload} />
        {list.loading ? (
          <Spinner />
        ) : !list.data?.length ? (
          <Empty icon="megaphone" title="還沒有公告" />
        ) : (
          <ul className="announcement-list">
            {list.data.map((a) => (
              <li key={a.id} className={`announcement${a.urgent ? ' urgent' : ''}`}>
                <div className="announcement-head">
                  {a.urgent ? <Badge tone="critical" label="重要" /> : null}
                  <strong className="grow">{a.title}</strong>
                  <Button size="sm" variant="ghost" icon="trash" onClick={() => withdraw(a)} aria-label={`撤回 ${a.title}`} title="撤回" />
                </div>
                <p className="prewrap">{a.content}</p>
                <span className="muted small">
                  {formatDateTime(a.createdAt)}・通知 {a.recipientCount} 位學生
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ invite code */

export function JoinCodeCard({ course, onChanged }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const code = course.joinCode;

  const regenerate = async () => {
    if (code && !(await confirm({ title: '重新產生邀請碼', message: `舊的邀請碼「${code}」會立即失效，已加入的學生不受影響。`, confirmText: '重新產生' }))) return;
    setBusy(true);
    try {
      const result = await api.courses.regenerateJoinCode(course.id);
      toast(`新的邀請碼：${result.joinCode}`);
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!(await confirm({ title: '停用邀請碼', message: '停用後學生不能再用邀請碼加入，已加入的學生不受影響。', confirmText: '停用' }))) return;
    setBusy(true);
    try {
      await api.courses.disableJoinCode(course.id);
      toast('已停用邀請碼');
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="邀請碼" subtitle="學生在「我的課程」輸入邀請碼即可自行加入；被移出的學生不能再用邀請碼回來">
      {code ? (
        <div className="row wrap join-code">
          <span className="join-code-value" aria-label="目前的邀請碼">
            {code}
          </span>
          <CopyButton text={code} label="複製" />
          <Button size="sm" icon="refresh" loading={busy} onClick={regenerate}>
            重新產生
          </Button>
          <Button size="sm" variant="ghost" icon="x" disabled={busy} onClick={disable}>
            停用
          </Button>
          {course.status !== 'published' ? <span className="small text-warning">課程發布後才能用邀請碼加入</span> : null}
        </div>
      ) : (
        <div className="row wrap">
          <span className="muted">目前未開放邀請碼，學生只能由你用 Email 或 CSV 加入。</span>
          <Button size="sm" variant="primary" icon="key" loading={busy} onClick={regenerate}>
            產生邀請碼
          </Button>
        </div>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ student questions (問老師) */

const TQ_FILTERS = [
  { value: 'open', label: '待回覆' },
  { value: 'answered', label: '已回覆' },
  { value: '', label: '全部' },
];
const TQ_STATUS = { open: { tone: 'warning', label: '待回覆' }, answered: { tone: 'good', label: '已回覆' }, closed: { tone: 'info', label: '不需回覆' } };

function TeacherQuestionItem({ item, onChanged }) {
  const [reply, setReply] = useState(item.answer || '');
  const [certify, setCertify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(item.status !== 'answered');
  const toast = useToast();
  const status = TQ_STATUS[item.status] || TQ_STATUS.open;

  const send = async (event) => {
    event.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    try {
      await api.teacherQuestions.answer(item.id, { answer: reply.trim(), certify });
      toast(certify ? '已回覆，並存成老師認證答案' : '已回覆，學生會收到通知');
      setEditing(false);
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    setBusy(true);
    try {
      await api.teacherQuestions.close(item.id);
      toast('已標為不需回覆');
      onChanged();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="tq-item">
      <div className="tq-head">
        <Badge tone={status.tone} label={status.label} />
        <span className="muted small">
          {item.student ? item.student.name : '匿名同學'}・{formatDateTime(item.createdAt)}
        </span>
        {item.origin === 'direct' ? <Badge tone="info" label="直接提問" /> : null}
        {item.certified ? <Badge tone="good" label="已存成老師認證答案" /> : null}
      </div>
      <p className="tq-question prewrap">{item.question}</p>
      {item.video ? (
        <p className="small">
          關於：
          <Link to={`/courses/${item.courseId}?view=study&video=${item.video.id}`}>{item.video.title}</Link>
          {item.video.atSec !== null ? ` ${formatSeconds(item.video.atSec)}` : ''}
        </p>
      ) : null}
      {item.note ? <p className="tq-note prewrap">補充：{item.note}</p> : null}
      {item.origin === 'direct' ? null : (
        <details className="tq-ai">
          <summary className="small">
            AI 的回答{item.aiAnswered ? (item.aiAnswerSource === 'general' ? '（一般知識）' : '') : '（答不出來）'}
          </summary>
          <Markdown className="answer-md" text={item.aiAnswer} />
        </details>
      )}
      {editing ? (
        <form className="stack" onSubmit={send}>
          <textarea className="input" rows={3} maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="回覆學生（支援 Markdown）" aria-label="回覆內容" />
          <label className="check">
            <input type="checkbox" checked={certify} onChange={(e) => setCertify(e.target.checked)} />
            <span>同時存成老師認證答案：之後學生問同一題（換個說法也算），AI 助教直接回覆這個答案，不扣學生的 AI 次數，也會列在學生的「常見問題」</span>
          </label>
          <div className="row">
            <Button variant="primary" type="submit" icon="send" loading={busy} disabled={!reply.trim()}>
              回覆
            </Button>
            {item.status === 'open' ? (
              <Button variant="ghost" onClick={close} disabled={busy}>
                不需回覆
              </Button>
            ) : null}
            {item.status === 'answered' ? (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="teacher-reply">
          <span className="teacher-reply-head">
            <Icon name="user" size={13} /> 你的回覆・{formatDateTime(item.answeredAt)}
          </span>
          <Markdown className="answer-md" text={item.answer} />
          <div>
            <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(true)}>
              修改回覆
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function StudentQuestionsTab({ courseId, onChanged }) {
  const [status, setStatus] = useState('open');
  const list = useAsync(() => api.courses.teacherQuestions(courseId, status ? { status } : undefined), [courseId, status]);
  const changed = () => {
    list.reload({ silent: true });
    onChanged?.();
  };
  return (
    <Card
      title="學生提問"
      subtitle="學生在課程頁「問老師」直接提的問題，以及從 AI 助教轉來的問題（多半是 AI 答不出來的）。回覆會通知學生並顯示在學生的「問老師」分頁；存成老師認證答案後，學生之後問同一題（換個說法也算），AI 助教會直接用你的答案回覆。"
      actions={
        <div className="segmented" role="group" aria-label="篩選">
          {TQ_FILTERS.map((f) => (
            <button key={f.value} type="button" className={status === f.value ? 'active' : ''} aria-pressed={status === f.value} onClick={() => setStatus(f.value)}>
              {f.label}
              {f.value === 'open' && list.data?.open ? ` (${list.data.open})` : ''}
            </button>
          ))}
        </div>
      }
    >
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading ? (
        <Spinner />
      ) : !list.data?.items.length ? (
        <Empty icon="chat" title={status === 'open' ? '沒有待回覆的問題' : '還沒有學生提問'} />
      ) : (
        <ul className="tq-list">
          {list.data.items.map((item) => (
            <TeacherQuestionItem key={item.id} item={item} onChanged={changed} />
          ))}
        </ul>
      )}
    </Card>
  );
}
