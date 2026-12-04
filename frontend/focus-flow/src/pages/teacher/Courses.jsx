import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { Link, navigate } from '../../lib/router.jsx';
import { COURSE_STATUS_LABELS, formatDate } from '../../lib/format.js';
import { Badge, Button, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, useToast } from '../../components/ui.jsx';

export function CourseFormFields({ form, setForm, teachers }) {
  return (
    <>
      <Field label="課程名稱" required>
        {(id) => <input id={id} className="input" maxLength={100} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
      </Field>
      <Field label="課程說明">
        {(id) => <textarea id={id} className="input" rows={4} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
      </Field>
      <div className="grid-2">
        <Field label="狀態" hint="學生只看得到「已發布」的課程">
          {(id) => (
            <select id={id} className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Object.entries(COURSE_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
        {teachers ? (
          <Field label="授課教師" required>
            {(id) => (
              <select id={id} className="input" required value={form.teacherId} onChange={(e) => setForm({ ...form, teacherId: e.target.value })}>
                <option value="">請選擇</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}（{t.email}）
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
      </div>
    </>
  );
}

export function useTeachers(enabled) {
  return useAsync(() => api.admin.users({ role: 'teacher', status: 'active', pageSize: 100 }).then((r) => r.items), [], { skip: !enabled });
}

export function CourseList({ user }) {
  const isAdmin = user.role === 'admin';
  useDocumentTitle('課程管理');
  const [filter, setFilter] = useState({ status: '', q: '' });
  const courses = useAsync(() => api.courses.list({ status: filter.status || undefined, q: filter.q || undefined }), [filter.status, filter.q]);
  const teachers = useTeachers(isAdmin);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', status: 'draft', teacherId: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  const base = isAdmin ? '/admin/courses' : '/courses';

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { title: form.title.trim(), description: form.description.trim(), status: form.status };
      if (isAdmin) body.teacherId = form.teacherId;
      const created = await api.courses.create(body);
      toast('課程已建立');
      setOpen(false);
      navigate(`${base}/${created.id}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={isAdmin ? '課程' : '課程管理'}
        subtitle={isAdmin ? '所有教師的課程' : '建立課程、上傳影片並管理修課學生'}
        actions={
          <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>
            新增課程
          </Button>
        }
      />
      <div className="filters">
        <input className="input" type="search" placeholder="搜尋課程名稱" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="搜尋課程" />
        <select className="input" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} aria-label="狀態">
          <option value="">全部狀態</option>
          {Object.entries(COURSE_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {courses.loading && !courses.data ? (
        <Spinner />
      ) : !courses.data?.length ? (
        <Empty icon="book" title="沒有符合的課程" action={<Button variant="primary" icon="plus" onClick={() => setOpen(true)}>新增課程</Button>} />
      ) : (
        <div className="table-wrap card">
          <table className="table">
            <thead>
              <tr>
                <th>課程</th>
                {isAdmin ? <th>教師</th> : null}
                <th>狀態</th>
                <th className="num">影片</th>
                <th className="num">學生</th>
                <th>建立日期</th>
              </tr>
            </thead>
            <tbody>
              {courses.data.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link to={`${base}/${c.id}`} className="link strong">
                      {c.title}
                    </Link>
                    <div className="muted small clamp-1">{c.description}</div>
                  </td>
                  {isAdmin ? <td>{c.teacher?.name || '—'}</td> : null}
                  <td>
                    <Badge status={c.status} label={COURSE_STATUS_LABELS[c.status]} />
                  </td>
                  <td className="num">{c.videoCount ?? '—'}</td>
                  <td className="num">{c.studentCount ?? '—'}</td>
                  <td className="muted">{formatDate(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal
        open={open}
        title="新增課程"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button variant="primary" type="submit" form="course-form" loading={busy}>
              建立
            </Button>
          </>
        }
      >
        <form id="course-form" className="stack" onSubmit={create}>
          <CourseFormFields form={form} setForm={setForm} teachers={isAdmin ? teachers.data || [] : null} />
          {error ? <p className="form-error">{error}</p> : null}
        </form>
      </Modal>
    </>
  );
}
