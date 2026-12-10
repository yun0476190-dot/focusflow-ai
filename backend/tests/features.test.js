'use strict';

/**
 * Transcript editing, answer ratings, course announcements, invite codes and CSV exports.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { mockEmbed } = require('../src/utils/mockEmbedding');
const { toCsv } = require('../src/utils/csv');

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

const TEXTS = [
  '外來建最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。',
  '第三正規化要求消除遞移相依，非鍵屬性不能間接相依於主鍵。',
  '交易必須滿足 ACID：原子性、一致性、隔離性與持久性。外來建也會在交易中檢查。',
];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  const video = await h.createProcessedVideo(course, teacher.user, TEXTS, { title: '資料庫第一講' });
  return { teacher, student, course, video };
}

async function askInConversation(token, courseId, content) {
  const convo = await h.call('POST', `/api/courses/${courseId}/conversations`, { token, body: {} });
  assert.equal(convo.status, 201, JSON.stringify(convo.body));
  const sent = await h.call('POST', `/api/conversations/${convo.body.data.id}/messages`, { token, body: { content } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  return { conversationId: convo.body.data.id, assistant: sent.body.data.assistantMessage };
}

/* ------------------------------------------------------------------ transcript editing */

test('the course teacher corrects a transcript segment: text, vector, history and FAQ cache follow', async () => {
  const { teacher, student, course, video } = await setup();
  await h.models.Faq.create({ courseId: course._id, question: 'q', normalizedQuestion: 'q', answer: 'a', cacheFingerprint: 'x' });
  const transcript = await h.call('GET', `/api/videos/${video._id}/transcript`, { token: teacher.token });
  const first = transcript.body.data.segments[0];
  assert.equal(first.edited, false);

  const fixed = '外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。';
  const res = await h.call('PATCH', `/api/videos/${video._id}/transcript/${first.segmentId}`, { token: teacher.token, body: { text: fixed } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.changed, true);
  assert.equal(res.body.data.segment.text, fixed);
  assert.equal(res.body.data.segment.edited, true);
  assert.equal(res.body.data.faqCleared, 1);

  const stored = await h.models.VideoSegment.findOne({ segmentId: first.segmentId }).lean();
  assert.deepEqual(stored.embedding, mockEmbed(fixed, h.env.embedding.dimension), 're-embedded under the current contract');
  assert.equal(stored.embeddingProvider, 'mock');
  assert.equal(stored.corrections.length, 1);
  assert.equal(stored.corrections[0].before, TEXTS[0]);
  assert.equal(await h.models.Faq.countDocuments({ courseId: course._id }), 0);

  const again = await h.call('GET', `/api/videos/${video._id}/transcript`, { token: student.token });
  assert.equal(again.body.data.segments[0].text, fixed);
  assert.equal(again.body.data.segments[0].edited, true);

  const same = await h.call('PATCH', `/api/videos/${video._id}/transcript/${first.segmentId}`, { token: teacher.token, body: { text: fixed } });
  assert.equal(same.body.data.changed, false, 'unchanged text is a no-op');
});

test('transcript editing is limited to the video owner and validated', async () => {
  const { student, video } = await setup();
  const other = await h.createUser('teacher');
  const segmentId = `${video._id}_c0`;
  const url = `/api/videos/${video._id}/transcript/${segmentId}`;
  assert.equal((await h.call('PATCH', url, { token: student.token, body: { text: 'x' } })).status, 403);
  assert.equal((await h.call('PATCH', url, { token: other.token, body: { text: 'x' } })).status, 403);
  const admin = await h.createUser('admin');
  assert.equal((await h.call('PATCH', url, { token: admin.token, body: { text: '   ' } })).body.error.code, 'VALIDATION_ERROR');
  assert.equal((await h.call('PATCH', `/api/videos/${video._id}/transcript/nope`, { token: admin.token, body: { text: 'x' } })).body.error.code, 'SEGMENT_NOT_FOUND');
  assert.equal((await h.call('PATCH', url, { token: admin.token, body: { text: '管理員也可以修正' } })).status, 200);
});

test('find and replace fixes a recurring misrecognition across the transcript', async () => {
  const { teacher, video } = await setup();
  const res = await h.call('POST', `/api/videos/${video._id}/transcript/replace`, { token: teacher.token, body: { find: '外來建', replace: '外來鍵' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.replaced, 2);
  const segments = await h.models.VideoSegment.find({ videoId: String(video._id) }).sort({ startSec: 1 }).lean();
  assert.ok(segments.every((s) => !s.text.includes('外來建')));
  assert.ok(segments[2].text.includes('外來鍵也會'));
  assert.equal(segments[1].corrections.length, 0, 'segments without a match are untouched');
  const none = await h.call('POST', `/api/videos/${video._id}/transcript/replace`, { token: teacher.token, body: { find: '不存在的詞', replace: 'x' } });
  assert.equal(none.body.data.replaced, 0);
});

/* ------------------------------------------------------------------ answer ratings */

test('students rate answers; teachers see the rating with its sources and FAQ entry', async () => {
  const { teacher, student, course } = await setup();
  const { conversationId, assistant } = await askInConversation(student.token, course._id, '什麼是第三正規化');
  assert.equal(assistant.status, 'completed');
  assert.equal(assistant.rating, null);

  const url = `/api/conversations/${conversationId}/messages/${assistant.id}/rating`;
  const down = await h.call('PUT', url, { token: student.token, body: { value: 'down', comment: '想知道和 BCNF 的差別' } });
  assert.equal(down.status, 200, JSON.stringify(down.body));
  assert.equal(down.body.data.rating.value, 'down');
  assert.equal(down.body.data.rating.comment, '想知道和 BCNF 的差別');

  const question = await h.models.Question.findOne({ courseId: course._id }).lean();
  assert.equal(question.rating.value, 'down');

  // Another student's or a foreign conversation is not reachable.
  const intruder = await h.createUser('student');
  assert.equal((await h.call('PUT', url, { token: intruder.token, body: { value: 'up' } })).status, 404);
  assert.equal((await h.call('PUT', url, { token: student.token, body: { value: 'meh' } })).body.error.code, 'VALIDATION_ERROR');

  const list = await h.call('GET', `/api/courses/${course._id}/answer-ratings`, { token: teacher.token });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.data.summary, { up: 0, down: 1 });
  const item = list.body.data.items[0];
  assert.equal(item.question, '什麼是第三正規化');
  assert.equal(item.rating.comment, '想知道和 BCNF 的差別');
  assert.equal(item.student.name, student.user.name);
  assert.ok(item.sources.length >= 1 && item.sources[0].segmentId, 'cited segments are listed for transcript fixes');
  assert.ok(item.faqId, 'the FAQ entry this answer created is linked');

  const stats = await h.call('GET', '/api/stats/teacher', { token: teacher.token, body: undefined });
  assert.deepEqual(stats.body.data.questions.ratings, { up: 0, down: 1 });

  // The teacher drops that cached answer only.
  const dropped = await h.call('DELETE', `/api/courses/${course._id}/faqs/${item.faqId}`, { token: teacher.token });
  assert.equal(dropped.status, 200);
  assert.equal(await h.models.Faq.countDocuments({ courseId: course._id }), 0);
  assert.equal((await h.call('DELETE', `/api/courses/${course._id}/faqs/${item.faqId}`, { token: teacher.token })).status, 404);

  // Taking the rating back.
  const cleared = await h.call('PUT', url, { token: student.token, body: { value: null } });
  assert.equal(cleared.body.data.rating, null);
  assert.equal((await h.models.Question.findById(question._id).lean()).rating ?? null, null);
  const empty = await h.call('GET', `/api/courses/${course._id}/answer-ratings`, { token: teacher.token });
  assert.equal(empty.body.data.items.length, 0);
  assert.equal((await h.call('GET', `/api/courses/${course._id}/answer-ratings`, { token: student.token })).status, 403);
});

test('only completed answers can be rated, and a thumbs-up drops the comment', async () => {
  const { student, course } = await setup();
  const { conversationId, assistant } = await askInConversation(student.token, course._id, '交易的 ACID 是什麼');
  const up = await h.call('PUT', `/api/conversations/${conversationId}/messages/${assistant.id}/rating`, { token: student.token, body: { value: 'up', comment: 'ignored' } });
  assert.equal(up.body.data.rating.value, 'up');
  assert.equal(up.body.data.rating.comment, '');
  await h.models.Message.updateOne({ _id: assistant.id }, { $set: { status: 'failed' } });
  const failed = await h.call('PUT', `/api/conversations/${conversationId}/messages/${assistant.id}/rating`, { token: student.token, body: { value: 'down' } });
  assert.equal(failed.body.error.code, 'MESSAGE_NOT_RATABLE');
});

/* ------------------------------------------------------------------ announcements */

test('course announcements notify active students of that course only and can be withdrawn', async () => {
  const { teacher, student, course } = await setup();
  const outsider = await h.createUser('student');
  const revoked = await h.createUser('student');
  await h.enroll(revoked.user, course, 'revoked');

  const res = await h.call('POST', `/api/courses/${course._id}/announcements`, {
    token: teacher.token,
    body: { title: '期中考範圍', content: '第 1–4 講', urgent: true },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.data.recipientCount, 1);

  const bell = await h.call('GET', '/api/notifications', { token: student.token });
  assert.equal(bell.body.data.unreadCount, 1);
  const note = bell.body.data.items[0];
  assert.equal(note.source, 'course_announcement');
  assert.equal(note.title, '【資料庫】期中考範圍');
  assert.equal(note.urgent, true);
  assert.deepEqual(note.courseIds, [String(course._id)]);
  assert.equal((await h.call('GET', '/api/notifications', { token: outsider.token })).body.data.unreadCount, 0);
  assert.equal((await h.call('GET', '/api/notifications', { token: revoked.token })).body.data.unreadCount, 0);

  const list = await h.call('GET', `/api/courses/${course._id}/announcements`, { token: student.token });
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].author.name, teacher.user.name);
  assert.equal((await h.call('GET', `/api/courses/${course._id}/announcements`, { token: outsider.token })).status, 403);
  assert.equal((await h.call('POST', `/api/courses/${course._id}/announcements`, { token: student.token, body: { title: 'x', content: 'y' } })).status, 403);

  const withdrawn = await h.call('DELETE', `/api/courses/${course._id}/announcements/${res.body.data.id}`, { token: teacher.token });
  assert.equal(withdrawn.body.data.notificationsDeleted, 1);
  assert.equal((await h.call('GET', '/api/notifications', { token: student.token })).body.data.items.length, 0);
});

test('announcements need a published course and both fields', async () => {
  const teacher = await h.createUser('teacher');
  const draft = await h.createCourse(teacher.user, { status: 'draft' });
  const blocked = await h.call('POST', `/api/courses/${draft._id}/announcements`, { token: teacher.token, body: { title: 't', content: 'c' } });
  assert.equal(blocked.body.error.code, 'COURSE_NOT_PUBLISHED');
  const published = await h.createCourse(teacher.user);
  const empty = await h.call('POST', `/api/courses/${published._id}/announcements`, { token: teacher.token, body: { title: 't', content: ' ' } });
  assert.equal(empty.body.error.code, 'VALIDATION_ERROR');
});

test('deleting a course removes its announcements and their notifications', async () => {
  const { teacher, student, course } = await setup();
  await h.call('POST', `/api/courses/${course._id}/announcements`, { token: teacher.token, body: { title: 't', content: 'c' } });
  const res = await h.call('DELETE', `/api/courses/${course._id}`, { token: teacher.token });
  assert.equal(res.body.data.announcementsDeleted, 1);
  assert.equal(await h.models.Notification.countDocuments({ recipientId: student.user._id }), 0);
});

/* ------------------------------------------------------------------ invite codes */

test('students join a course with the invite code; removed students cannot come back by code', async () => {
  const teacher = await h.createUser('teacher');
  const course = await h.createCourse(teacher.user, { title: 'Python' });
  const student = await h.createUser('student');

  const issued = await h.call('POST', `/api/courses/${course._id}/join-code`, { token: teacher.token });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  const code = issued.body.data.joinCode;
  assert.match(code, /^[A-HJKMNP-Z2-9]{6}$/);
  assert.equal((await h.call('GET', `/api/courses/${course._id}`, { token: teacher.token })).body.data.joinCode, code);

  const joined = await h.call('POST', '/api/courses/join', { token: student.token, body: { code: ` ${code.toLowerCase().slice(0, 3)}-${code.slice(3)} ` } });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assert.equal(joined.body.data.title, 'Python');
  assert.equal(joined.body.data.alreadyEnrolled, false);
  const mine = await h.call('GET', '/api/courses', { token: student.token });
  assert.deepEqual(mine.body.data.map((c) => c.id), [String(course._id)]);
  assert.equal((await h.call('GET', `/api/courses/${course._id}`, { token: student.token })).body.data.joinCode, undefined, 'students never see the code');
  assert.equal((await h.call('POST', '/api/courses/join', { token: student.token, body: { code } })).body.data.alreadyEnrolled, true);

  await h.call('DELETE', `/api/courses/${course._id}/enrollments/${student.user._id}`, { token: teacher.token });
  assert.equal((await h.call('POST', '/api/courses/join', { token: student.token, body: { code } })).body.error.code, 'ENROLLMENT_REVOKED');

  assert.equal((await h.call('POST', '/api/courses/join', { token: teacher.token, body: { code } })).status, 403, 'students only');
  await h.call('DELETE', `/api/courses/${course._id}/join-code`, { token: teacher.token });
  const other = await h.createUser('student');
  assert.equal((await h.call('POST', '/api/courses/join', { token: other.token, body: { code } })).body.error.code, 'JOIN_CODE_INVALID');
  assert.equal((await h.call('POST', '/api/courses/join', { token: other.token, body: { code: '12' } })).body.error.code, 'VALIDATION_ERROR');
});

test('guessing invite codes is limited to 10 wrong tries per student', async () => {
  const teacher = await h.createUser('teacher');
  const course = await h.createCourse(teacher.user);
  const { body } = await h.call('POST', `/api/courses/${course._id}/join-code`, { token: teacher.token });
  const student = await h.createUser('student');
  const wrong = body.data.joinCode === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await h.call('POST', '/api/courses/join', { token: student.token, body: { code: wrong } })).body.error.code, 'JOIN_CODE_INVALID');
  }
  const blocked = await h.call('POST', '/api/courses/join', { token: student.token, body: { code: body.data.joinCode } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'TOO_MANY_JOIN_ATTEMPTS');
  const other = await h.createUser('student');
  assert.equal((await h.call('POST', '/api/courses/join', { token: other.token, body: { code: body.data.joinCode } })).status, 200, 'the limit is per student');
});

test('a draft course cannot be joined yet', async () => {
  const teacher = await h.createUser('teacher');
  const course = await h.createCourse(teacher.user, { status: 'draft' });
  const { body } = await h.call('POST', `/api/courses/${course._id}/join-code`, { token: teacher.token });
  const student = await h.createUser('student');
  assert.equal((await h.call('POST', '/api/courses/join', { token: student.token, body: { code: body.data.joinCode } })).body.error.code, 'COURSE_NOT_PUBLISHED');
});

/* ------------------------------------------------------------------ CSV exports */

test('teachers export question logs and progress as Excel-friendly CSV', async () => {
  const { teacher, student, course } = await setup();
  await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: '=1+1 外來鍵是什麼' } });

  const res = await h.call('GET', `/api/courses/${course._id}/exports/questions`, { token: teacher.token });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename=.*filename\*=UTF-8''/);
  // fetch's text() swallows the BOM; the builder itself is checked below.
  assert.ok(res.text.startsWith('提問時間,課程,學生'), 'Chinese headers');
  assert.ok(toCsv(['a'], [['b,"c"']]).startsWith('﻿a\r\n"b,""c"""'), 'UTF-8 BOM, CRLF, RFC 4180 quoting');
  assert.ok(res.text.includes("'=1+1 外來鍵是什麼"), 'formula-looking text is neutralised');
  assert.ok(res.text.includes(student.user.email));

  const progress = await h.call('GET', `/api/courses/${course._id}/exports/students`, { token: teacher.token });
  assert.ok(progress.text.includes('觀看進度') && progress.text.includes(student.user.name));
  assert.equal((await h.call('GET', `/api/courses/${course._id}/exports/questions`, { token: student.token })).status, 403);

  const admin = await h.createUser('admin');
  const all = await h.call('GET', `/api/admin/questions/export?q=${encodeURIComponent('外來鍵')}`, { token: admin.token });
  assert.equal(all.status, 200);
  assert.ok(all.text.includes('外來鍵是什麼'));
  const filtered = await h.call('GET', '/api/admin/questions/export?status=failed', { token: admin.token });
  assert.ok(!filtered.text.includes('外來鍵是什麼'), 'filters apply to the export');
  assert.equal((await h.call('GET', '/api/admin/questions/export', { token: teacher.token })).status, 403);
});
