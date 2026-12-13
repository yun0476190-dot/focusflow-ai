import { useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Button, ErrorBox, Spinner, useConfirm, useToast } from '../../components/ui.jsx';

/** All notes of a course as Markdown, grouped by lecture in the order given. */
export function notesToMarkdown(courseTitle, notes) {
  const lines = [`# ${courseTitle} 筆記`, ''];
  let current = null;
  for (const note of notes) {
    if (note.videoId !== current) {
      current = note.videoId;
      lines.push(`## ${note.videoTitle || '課程影片'}`, '');
    }
    lines.push(`- [${formatSeconds(note.atSec)}] ${note.text ? note.text.replace(/\n+/g, ' ') : '（書籤）'}`);
  }
  return `${lines.join('\n')}\n`;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function NoteItem({ note, onJump, onSave, onDelete, showVideo }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    if (await onSave(note, text.trim())) setEditing(false);
    setBusy(false);
  };
  return (
    <li className="note">
      <button type="button" className="timestamp-btn" onClick={() => onJump({ videoId: note.videoId, startSec: note.atSec })} title={showVideo ? `${note.videoTitle} ${formatSeconds(note.atSec)}` : '跳到這個時間點'}>
        <Icon name="play" size={11} />
        {formatSeconds(note.atSec)}
      </button>
      {editing ? (
        <form className="note-edit" onSubmit={save}>
          <textarea className="input" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} aria-label="筆記內容" autoFocus />
          <div className="row">
            <Button size="sm" variant="primary" type="submit" loading={busy}>
              儲存
            </Button>
            <Button size="sm" onClick={() => setEditing(false)}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        <p className={`note-text prewrap${note.text ? '' : ' muted'}`}>{note.text || '（書籤）'}</p>
      )}
      {!editing ? (
        <div className="note-actions">
          <Button
            size="sm"
            variant="ghost"
            icon="edit"
            onClick={() => {
              setText(note.text);
              setEditing(true);
            }}
            title="修改"
            aria-label="修改筆記"
          />
          <Button size="sm" variant="ghost" icon="trash" onClick={() => onDelete(note)} title="刪除" aria-label="刪除筆記" />
        </div>
      ) : null}
    </li>
  );
}

/**
 * "筆記": private notes at lecture moments. The time is taken when the student starts typing,
 * so a note lands where the thought came up, not where the video was when they hit save.
 */
export function NotesPanel({ courseId, courseTitle, video, videoOrder = [], currentTime, onJump }) {
  const notes = useAsync(() => api.notes.list(courseId), [courseId]);
  const [scope, setScope] = useState('video');
  const [draft, setDraft] = useState('');
  const [stamp, setStamp] = useState(null);
  const [saving, setSaving] = useState(false);
  const composer = useRef(null);
  const toast = useToast();
  const confirm = useConfirm();

  // Lecture order of the course page, then time within a lecture.
  const all = useMemo(() => {
    const rank = new Map(videoOrder.map((id, index) => [id, index]));
    const position = (n) => rank.get(n.videoId) ?? Number.MAX_SAFE_INTEGER;
    return [...(notes.data || [])].sort((a, b) => position(a) - position(b) || a.videoId.localeCompare(b.videoId) || a.atSec - b.atSec);
  }, [notes.data, videoOrder]);
  const groups = useMemo(() => {
    const result = [];
    for (const note of scope === 'all' ? all : all.filter((n) => n.videoId === video?.id)) {
      if (result[result.length - 1]?.videoId !== note.videoId) result.push({ videoId: note.videoId, title: note.videoTitle, notes: [] });
      result[result.length - 1].notes.push(note);
    }
    return result;
  }, [all, scope, video?.id]);
  const at = stamp ?? currentTime;

  const create = async (text) => {
    if (!video) return;
    setSaving(true);
    try {
      const created = await api.notes.create(courseId, { videoId: video.id, atSec: text ? at : currentTime, text });
      notes.setData((list) => [...(list || []), created]);
      if (text) {
        setDraft('');
        setStamp(null);
      } else toast(`已在 ${formatSeconds(created.atSec)} 加上書籤`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setSaving(false);
    }
  };

  const save = async (note, text) => {
    try {
      const updated = await api.notes.update(note.id, { text });
      notes.setData((list) => list.map((n) => (n.id === note.id ? updated : n)));
      return true;
    } catch (e) {
      toast(e.message, 'critical');
      return false;
    }
  };

  const remove = async (note) => {
    if (!(await confirm({ title: '刪除筆記', message: '確定刪除這則筆記？', danger: true, confirmText: '刪除' }))) return;
    try {
      await api.notes.remove(note.id);
      notes.setData((list) => list.filter((n) => n.id !== note.id));
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  if (notes.loading && !notes.data) return <Spinner />;
  if (notes.error) return <ErrorBox error={notes.error} onRetry={notes.reload} />;
  return (
    <div className="notes">
      {video ? (
        <form
          className="note-composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) create(draft.trim());
          }}
        >
          <textarea
            ref={composer}
            className="input"
            rows={2}
            maxLength={1000}
            value={draft}
            placeholder="寫下這裡的重點或疑問（Ctrl+Enter 儲存）"
            aria-label="筆記內容"
            onChange={(e) => {
              if (stamp === null) setStamp(currentTime);
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && draft.trim()) {
                e.preventDefault();
                create(draft.trim());
              }
            }}
          />
          <div className="note-composer-foot">
            <span className="muted small">
              記在 <strong>{formatSeconds(at)}</strong>
              {stamp !== null ? (
                <button type="button" className="link-btn" onClick={() => setStamp(currentTime)}>
                  改用目前時間
                </button>
              ) : null}
            </span>
            <div className="row">
              <Button size="sm" icon="pin" onClick={() => create('')} loading={saving && !draft.trim()} title="在目前時間點加書籤">
                書籤
              </Button>
              <Button size="sm" variant="primary" type="submit" icon="plus" loading={saving && Boolean(draft.trim())} disabled={!draft.trim()}>
                新增筆記
              </Button>
            </div>
          </div>
        </form>
      ) : null}
      <div className="notes-tools">
        <div className="segmented segmented-sm" role="group" aria-label="筆記範圍">
          <button type="button" className={scope === 'video' ? 'active' : ''} aria-pressed={scope === 'video'} onClick={() => setScope('video')}>
            這支影片
          </button>
          <button type="button" className={scope === 'all' ? 'active' : ''} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
            全部影片（{all.length}）
          </button>
        </div>
        {all.length ? (
          <Button size="sm" variant="ghost" icon="download" onClick={() => download(`${courseTitle}-筆記.md`, notesToMarkdown(courseTitle, all))}>
            下載
          </Button>
        ) : null}
      </div>
      {!groups.length ? (
        <p className="muted pad">{scope === 'video' ? '這支影片還沒有筆記。看影片時隨手記下重點，之後點時間就能跳回來。' : '這門課還沒有筆記。'}</p>
      ) : (
        groups.map((group) => (
          <section key={group.videoId} className="note-group">
            {scope === 'all' ? <h4 className="note-video">{group.title || '課程影片'}</h4> : null}
            <ul className="note-list">
              {group.notes.map((note) => (
                <NoteItem key={note.id} note={note} onJump={onJump} onSave={save} onDelete={remove} showVideo={scope === 'all'} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
