import { useState } from 'react';
import { api } from '../lib/api.js';
import { updateSessionUser } from '../lib/session.js';
import { useAsync, useDocumentTitle } from '../lib/hooks.js';
import { FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUS_LABELS, formatDateTime, ROLE_LABELS } from '../lib/format.js';
import { useAvatarUrl } from '../components/Layout.jsx';
import { Avatar, Badge, Button, Card, Empty, Field, PageHeader, useToast } from '../components/ui.jsx';

export function ProfilePage({ user }) {
  useDocumentTitle('個人設定');
  const avatarUrl = useAvatarUrl(user);
  const toast = useToast();
  const [profile, setProfile] = useState({ name: user.name, email: user.email, currentPassword: '' });
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});
  const feedback = useAsync(() => api.feedback.mine(), []);
  const emailChanged = profile.email.trim().toLowerCase() !== user.email.toLowerCase();

  const saveProfile = async (event) => {
    event.preventDefault();
    setBusy('profile');
    setErrors({});
    try {
      const body = { name: profile.name.trim() };
      if (emailChanged) Object.assign(body, { email: profile.email.trim(), currentPassword: profile.currentPassword });
      const updated = await api.auth.updateMe(body);
      updateSessionUser(updated);
      setProfile((p) => ({ ...p, currentPassword: '' }));
      toast('個人資料已更新');
    } catch (e) {
      setErrors({ profile: e.message });
    } finally {
      setBusy(null);
    }
  };

  const savePassword = async (event) => {
    event.preventDefault();
    setErrors({});
    if (passwords.newPassword !== passwords.confirm) return setErrors({ password: '兩次輸入的新密碼不一致' });
    setBusy('password');
    try {
      await api.auth.changePassword({ currentPassword: passwords.currentPassword, newPassword: passwords.newPassword });
      setPasswords({ currentPassword: '', newPassword: '', confirm: '' });
      toast('密碼已變更');
    } catch (e) {
      setErrors({ password: e.message });
    } finally {
      setBusy(null);
    }
  };

  const uploadAvatar = async (file) => {
    if (!file) return;
    if (file.size > 1024 * 1024) return toast('頭貼不可超過 1 MiB', 'critical');
    setBusy('avatar');
    try {
      const avatar = await api.auth.uploadAvatar(file);
      updateSessionUser({ avatar });
      toast('頭貼已更新');
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader title="個人設定" />
      <div className="grid-2 gap-lg align-start">
        <div className="stack-lg">
          <Card title="基本資料">
            <div className="profile-head">
              <Avatar name={user.name} src={avatarUrl} size={72} />
              <div>
                <strong>{user.name}</strong>
                <div className="muted small">{ROLE_LABELS[user.role]}</div>
                <label className="btn btn-secondary btn-sm file-btn">
                  {busy === 'avatar' ? <span className="spinner spinner-sm" /> : null}
                  <span>更換頭貼</span>
                  <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => uploadAvatar(e.target.files[0])} />
                </label>
              </div>
            </div>
            <form className="stack" onSubmit={saveProfile}>
              <Field label="姓名" required>
                {(id) => <input id={id} className="input" maxLength={50} required value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />}
              </Field>
              <Field label="Email" required>
                {(id) => <input id={id} className="input" type="email" required value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />}
              </Field>
              {emailChanged ? (
                <Field label="目前密碼" required hint="變更 Email 需要驗證目前密碼">
                  {(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={profile.currentPassword} onChange={(e) => setProfile({ ...profile, currentPassword: e.target.value })} />}
                </Field>
              ) : null}
              {errors.profile ? <p className="form-error">{errors.profile}</p> : null}
              <div>
                <Button variant="primary" type="submit" loading={busy === 'profile'}>
                  儲存
                </Button>
              </div>
            </form>
          </Card>
          <Card title="變更密碼">
            <form className="stack" onSubmit={savePassword}>
              <Field label="目前密碼" required>
                {(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={passwords.currentPassword} onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })} />}
              </Field>
              <Field label="新密碼" required hint="至少 8 個字元">
                {(id) => <input id={id} className="input" type="password" autoComplete="new-password" minLength={8} required value={passwords.newPassword} onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })} />}
              </Field>
              <Field label="確認新密碼" required>
                {(id) => <input id={id} className="input" type="password" autoComplete="new-password" required value={passwords.confirm} onChange={(e) => setPasswords({ ...passwords, confirm: e.target.value })} />}
              </Field>
              {errors.password ? <p className="form-error">{errors.password}</p> : null}
              <div>
                <Button variant="primary" type="submit" loading={busy === 'password'}>
                  變更密碼
                </Button>
              </div>
            </form>
          </Card>
        </div>
        <Card title="我的問題回報">
          {!feedback.data?.length ? (
            <Empty icon="bug" title="沒有回報紀錄">遇到問題時可點右上角的回報按鈕。</Empty>
          ) : (
            <ul className="my-feedback">
              {feedback.data.map((f) => (
                <li key={f.id}>
                  <div className="row wrap">
                    <Badge status={f.status} label={FEEDBACK_STATUS_LABELS[f.status]} />
                    <strong>{FEEDBACK_CATEGORY_LABELS[f.category]}</strong>
                    <span className="muted small">{formatDateTime(f.createdAt)}</span>
                  </div>
                  <p className="clamp-2">{f.description}</p>
                  {f.adminNote ? <p className="small">管理員回覆：{f.adminNote}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
