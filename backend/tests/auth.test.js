'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { consoleOutbox } = require('../src/services/mailer.service');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

test('students can self-register; other roles cannot', async () => {
  const ok = await h.call('POST', '/api/auth/register', { body: { name: '小明', email: 'Ming@Test.local', password: 'Password123!' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.user.role, 'student');
  assert.equal(ok.body.data.user.email, 'ming@test.local');
  assert.ok(ok.body.data.token);
  assert.equal(ok.body.data.user.passwordHash, undefined);

  const teacher = await h.call('POST', '/api/auth/register', { body: { name: 'x', email: 't@test.local', password: 'Password123!', role: 'teacher' } });
  assert.equal(teacher.status, 400);

  const dup = await h.call('POST', '/api/auth/register', { body: { name: '小明', email: 'ming@test.local', password: 'Password123!' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'DUPLICATE_RESOURCE');

  const weak = await h.call('POST', '/api/auth/register', { body: { name: 'a', email: 'a@test.local', password: '123' } });
  assert.equal(weak.status, 400);
});

test('login validates credentials, role and lockout in the documented order', async () => {
  const { user, password } = await h.createUser('teacher', { email: 'teach@test.local' });
  const wrong = await h.call('POST', '/api/auth/login', { body: { email: user.email, password: 'nope', role: 'teacher' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');

  const mismatch = await h.call('POST', '/api/auth/login', { body: { email: user.email, password, role: 'student' } });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.error.code, 'ROLE_MISMATCH');

  const adminEntry = await h.call('POST', '/api/auth/admin/login', { body: { email: user.email, password } });
  assert.equal(adminEntry.status, 403);
  assert.equal(adminEntry.body.error.message, '此入口僅供管理員使用');

  const ok = await h.call('POST', '/api/auth/login', { body: { email: 'TEACH@test.local', password, role: 'teacher' } });
  assert.equal(ok.status, 200);
  const me = await h.call('GET', '/api/auth/me', { token: ok.body.data.token });
  assert.equal(me.body.data.role, 'teacher');
});

test('five wrong passwords lock the account', async () => {
  const { user, password } = await h.createUser('student');
  for (let i = 0; i < 4; i += 1) {
    const r = await h.call('POST', '/api/auth/login', { body: { email: user.email, password: 'bad' } });
    assert.equal(r.status, 401);
  }
  const locked = await h.call('POST', '/api/auth/login', { body: { email: user.email, password: 'bad' } });
  assert.equal(locked.status, 429);
  const stillLocked = await h.call('POST', '/api/auth/login', { body: { email: user.email, password } });
  assert.equal(stillLocked.status, 429);
  assert.equal(stillLocked.body.error.code, 'TOO_MANY_LOGIN_ATTEMPTS');
});

test('inactive users are rejected at login and on every request', async () => {
  const { user, password, token } = await h.createUser('student');
  await h.models.User.updateOne({ _id: user._id }, { $set: { isActive: false } });
  const login = await h.call('POST', '/api/auth/login', { body: { email: user.email, password } });
  assert.equal(login.status, 403);
  assert.equal(login.body.error.code, 'USER_INACTIVE');
  const me = await h.call('GET', '/api/auth/me', { token });
  assert.equal(me.status, 401);
});

test('protected routes require a valid token', async () => {
  assert.equal((await h.call('GET', '/api/courses')).status, 401);
  const bad = await h.call('GET', '/api/courses', { token: 'garbage' });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error.code, 'INVALID_TOKEN');
});

test('profile: email change needs the current password; password change works', async () => {
  const { token, password, user } = await h.createUser('student');
  const rename = await h.call('PATCH', '/api/auth/me', { token, body: { name: '新名字' } });
  assert.equal(rename.body.data.name, '新名字');
  const noPw = await h.call('PATCH', '/api/auth/me', { token, body: { email: 'new@test.local' } });
  assert.equal(noPw.body.error.code, 'CURRENT_PASSWORD_INCORRECT');
  const withPw = await h.call('PATCH', '/api/auth/me', { token, body: { email: 'new@test.local', currentPassword: password } });
  assert.equal(withPw.body.data.email, 'new@test.local');

  const change = await h.call('POST', '/api/auth/change-password', { token, body: { currentPassword: password, newPassword: 'Another123!' } });
  assert.equal(change.status, 200);
  const login = await h.call('POST', '/api/auth/login', { body: { email: 'new@test.local', password: 'Another123!' } });
  assert.equal(login.status, 200);
  assert.ok(user);
});

test('changing the password signs out other devices; this device gets a new token', async () => {
  const { token: phone, password, user } = await h.createUser('student');
  const login = await h.call('POST', '/api/auth/login', { body: { email: user.email, password } });
  const laptop = login.body.data.token;
  assert.equal((await h.call('GET', '/api/auth/me', { token: phone })).status, 200);

  const change = await h.call('POST', '/api/auth/change-password', { token: laptop, body: { currentPassword: password, newPassword: 'Another123!' } });
  assert.equal(change.status, 200);
  const fresh = change.body.data.token;
  assert.ok(fresh && fresh !== laptop);
  for (const old of [phone, laptop]) {
    const me = await h.call('GET', '/api/auth/me', { token: old });
    assert.equal(me.status, 401);
    assert.equal(me.body.error.code, 'INVALID_TOKEN');
  }
  assert.equal((await h.call('GET', '/api/auth/me', { token: fresh })).status, 200);
});

test('"sign out everywhere" ends every session, including this one', async () => {
  const { token, password, user } = await h.createUser('student');
  const other = (await h.call('POST', '/api/auth/login', { body: { email: user.email, password } })).body.data.token;
  const out = await h.call('POST', '/api/auth/logout-all', { token });
  assert.equal(out.status, 200);
  assert.equal((await h.call('GET', '/api/auth/me', { token })).status, 401);
  assert.equal((await h.call('GET', '/api/auth/me', { token: other })).status, 401);
  const again = await h.call('POST', '/api/auth/login', { body: { email: user.email, password } });
  assert.equal((await h.call('GET', '/api/auth/me', { token: again.body.data.token })).status, 200);
});

test('tokens from before token versions existed keep working until revoked', async () => {
  const jwt = require('jsonwebtoken');
  const { user } = await h.createUser('student');
  const legacy = jwt.sign({ sub: String(user._id), typ: 'access' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  assert.equal((await h.call('GET', '/api/auth/me', { token: legacy })).status, 200);
  await h.call('POST', '/api/auth/logout-all', { token: legacy });
  assert.equal((await h.call('GET', '/api/auth/me', { token: legacy })).status, 401);
});

test('an admin password reset or deactivation ends the user\'s sessions; reactivation does not revive them', async () => {
  const { token: adminToken } = await h.createUser('admin');
  const { user, token } = await h.createUser('student');
  const deactivate = await h.call('PATCH', `/api/admin/users/${user._id}`, { token: adminToken, body: { isActive: false } });
  assert.equal(deactivate.status, 200);
  await h.call('PATCH', `/api/admin/users/${user._id}`, { token: adminToken, body: { isActive: true } });
  assert.equal((await h.call('GET', '/api/auth/me', { token })).status, 401);

  const { user: other, token: otherToken } = await h.createUser('student');
  await h.call('PATCH', `/api/admin/users/${other._id}`, { token: adminToken, body: { password: 'Reset12345!' } });
  assert.equal((await h.call('GET', '/api/auth/me', { token: otherToken })).status, 401);
  assert.equal((await h.call('GET', '/api/auth/me', { token: adminToken })).status, 200, "the admin's own session is untouched");
});

test('a media token from before "sign out everywhere" stops streaming', async () => {
  const { issueMediaToken, verifyMediaToken } = require('../src/services/mediaToken.service');
  const { user, token } = await h.createUser('student');
  const media = issueMediaToken(user, { kind: 'video', resourceId: 'v1', urlPath: '/api/videos/v1/stream', mimeType: 'video/mp4' });
  assert.equal((await verifyMediaToken(media.token, { kind: 'video', resourceId: 'v1' })).id, String(user._id));
  await h.call('POST', '/api/auth/logout-all', { token });
  await assert.rejects(verifyMediaToken(media.token, { kind: 'video', resourceId: 'v1' }), { code: 'INVALID_MEDIA_TOKEN' });
});

test('web pages carry a strict Content-Security-Policy; API responses keep their own', async () => {
  const page = await h.call('GET', '/courses/abc');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/www\.youtube\.com/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(csp, /wasm-unsafe-eval|'unsafe-eval'/, 'pages never compile code');
  // Code practice workers run WebAssembly under their own policy, without JavaScript eval.
  const worker = await h.call('GET', '/sandbox/sql-worker.js');
  const workerCsp = worker.headers.get('content-security-policy');
  assert.match(workerCsp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.doesNotMatch(workerCsp, /'unsafe-eval'|'unsafe-inline'/);
  const api = await h.call('GET', '/api/health');
  assert.equal(api.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
});

test('password reset by emailed code (console transport)', async () => {
  const { user, token: before } = await h.createUser('student', { email: 'reset@test.local' });
  const unknown = await h.call('POST', '/api/auth/password-reset/request', { body: { email: 'nobody@test.local' } });
  assert.equal(unknown.status, 200);
  const req = await h.call('POST', '/api/auth/password-reset/request', { body: { email: user.email } });
  assert.equal(req.status, 200);
  const mail = consoleOutbox.filter((m) => m.to === user.email).pop();
  const code = mail.text.match(/\b(\d{6})\b/)[1];
  const wrong = await h.call('POST', '/api/auth/password-reset/confirm', { body: { email: user.email, code: '000000', newPassword: 'Brandnew123!' } });
  assert.equal(wrong.body.error.code, 'PASSWORD_RESET_CODE_INVALID');
  const ok = await h.call('POST', '/api/auth/password-reset/confirm', { body: { email: user.email, code, newPassword: 'Brandnew123!' } });
  assert.equal(ok.status, 200);
  const login = await h.call('POST', '/api/auth/login', { body: { email: user.email, password: 'Brandnew123!' } });
  assert.equal(login.status, 200);
  assert.equal((await h.call('GET', '/api/auth/me', { token: before })).status, 401, 'sessions from before the reset end');
});

test('avatar upload checks the real image bytes', async () => {
  const { token } = await h.createUser('student');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
  const form = new FormData();
  form.append('avatar', new Blob([png], { type: 'image/png' }), 'a.png');
  const ok = await h.call('PUT', '/api/auth/me/avatar', { token, form });
  assert.equal(ok.status, 200);
  const get = await h.call('GET', '/api/auth/me/avatar', { token });
  assert.equal(get.headers.get('content-type'), 'image/png');

  const fake = new FormData();
  fake.append('avatar', new Blob([Buffer.from('not an image at all, just text')], { type: 'image/png' }), 'x.png');
  const bad = await h.call('PUT', '/api/auth/me/avatar', { token, form: fake });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_AVATAR_FILE');
});
