import { useState } from 'react';
import { api } from '../lib/api.js';
import { FEEDBACK_CATEGORY_LABELS, FEEDBACK_SEVERITY_LABELS } from '../lib/format.js';
import { Button, Field, FileDrop, Modal, useToast } from './ui.jsx';

const MAX_FILES = 3;
const MAX_DESCRIPTION = 2000;

/** Topbar button that opens the issue-report form (category, severity, description, ≤3 screenshots). */
export function IssueReportLauncher() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ category: '', severity: '', description: '', courseVideoName: '' });
  const [files, setFiles] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const reset = () => {
    setForm({ category: '', severity: '', description: '', courseVideoName: '' });
    setFiles([]);
    setError(null);
  };

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    if (!form.category || !form.severity) return setError('請選擇問題類別與影響程度');
    if (!form.description.trim()) return setError('請描述遇到的問題');
    setBusy(true);
    try {
      await api.feedback.create({ ...form, pageContext: window.location.pathname, files });
      toast('已送出回報，感謝協助改善系統');
      reset();
      setOpen(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="ghost" icon="bug" onClick={() => setOpen(true)} title="回報問題" aria-label="回報問題" />
      <Modal
        open={open}
        title="回報問題"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button variant="primary" type="submit" form="issue-form" loading={busy}>
              送出
            </Button>
          </>
        }
      >
        <form id="issue-form" className="stack" onSubmit={submit}>
          <div className="grid-2">
            <Field label="問題類別" required>
              {(id) => (
                <select id={id} className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  <option value="">請選擇</option>
                  {Object.entries(FEEDBACK_CATEGORY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="影響程度" required>
              {(id) => (
                <select id={id} className="input" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                  <option value="">請選擇</option>
                  {Object.entries(FEEDBACK_SEVERITY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <Field label="相關課程或影片（選填）">
            {(id) => <input id={id} className="input" maxLength={200} value={form.courseVideoName} onChange={(e) => setForm({ ...form, courseVideoName: e.target.value })} />}
          </Field>
          <Field label="問題描述" required hint={`${form.description.length}/${MAX_DESCRIPTION}；請寫下操作步驟與看到的訊息`}>
            {(id) => (
              <textarea id={id} className="input" rows={5} maxLength={MAX_DESCRIPTION} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            )}
          </Field>
          <Field label={`截圖（最多 ${MAX_FILES} 張，JPG / PNG / WebP）`}>
            {(id) => (
              <FileDrop
                id={id}
                compact
                multiple
                icon="upload"
                accept="image/jpeg,image/png,image/webp"
                files={files}
                hint="可以直接拖曳截圖進來"
                onFiles={(chosen) => {
                  if (chosen.length > MAX_FILES) setError(`最多只能附 ${MAX_FILES} 張截圖`);
                  setFiles(chosen.slice(0, MAX_FILES));
                }}
              />
            )}
          </Field>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
