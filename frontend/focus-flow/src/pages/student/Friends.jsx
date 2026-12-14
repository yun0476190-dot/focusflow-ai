import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle, useInterval } from '../../lib/hooks.js';
import { formatDuration } from '../../lib/format.js';
import { Avatar, Button, Card, CopyButton, Empty, ErrorBox, Field, PageHeader, Spinner, useConfirm, useToast } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

export function ProgressFacts({ progress }) {
  const { weekWatchMinutes, todayGoals, streakDays, latestQuiz } = progress;
  return (
    <dl className="facts">
      <div>
        <dt>
          <Icon name="video" size={14} /> 本週觀看
        </dt>
        <dd>{formatDuration(weekWatchMinutes * 60)}</dd>
      </div>
      <div>
        <dt>
          <Icon name="calendar" size={14} /> 今日目標
        </dt>
        <dd>{todayGoals.total ? `${todayGoals.done} / ${todayGoals.total}` : '未安排'}</dd>
      </div>
      <div>
        <dt>
          <Icon name="flame" size={14} /> 連續打卡
        </dt>
        <dd>{streakDays ? `${streakDays} 天` : '—'}</dd>
      </div>
      <div>
        <dt>
          <Icon name="quiz" size={14} /> 自我複習
        </dt>
        <dd>{latestQuiz ? `${latestQuiz.score} / ${latestQuiz.total}` : '—'}</dd>
      </div>
    </dl>
  );
}

function FriendCard({ name, progress, you, action }) {
  return (
    <li className={`friend${you ? ' friend-you' : ''}`}>
      <div className="friend-head">
        <Avatar name={name} size={38} />
        <strong>{name}</strong>
        {you ? <span className="muted small">你的進度</span> : null}
        {action}
      </div>
      <ProgressFacts progress={progress} />
    </li>
  );
}

export function Friends() {
  useDocumentTitle('學習好友');
  const toast = useToast();
  const confirm = useConfirm();
  const code = useAsync(() => api.friends.code(), []);
  const list = useAsync(() => api.friends.list(), []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useInterval(() => list.reload({ silent: true }), 60000);

  const run = async (action, success) => {
    try {
      await action();
      if (success) toast(success);
      await list.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const send = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.friends.request(input);
      toast(result.status === 'accepted' ? `你和 ${result.user.name} 成為好友了` : `已送出邀請給 ${result.user.name}`);
      setInput('');
      list.reload({ silent: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const unfriend = async (friend) => {
    if (!(await confirm({ title: '解除好友', message: `解除後你和 ${friend.user.name} 都看不到對方的學習進度。確定嗎？`, confirmText: '解除好友', danger: true }))) return;
    run(() => api.friends.remove(friend.friendshipId), '已解除好友');
  };

  const data = list.data;
  return (
    <>
      <PageHeader title="學習好友" subtitle="和朋友互相看到學習進度，一起努力" />
      <div className="grid-2 gap-lg">
        <Card title="我的好友代碼" subtitle="把代碼傳給也在用 FocusFlow 的朋友，他輸入後你就會收到邀請">
          {code.loading && !code.data ? (
            <Spinner />
          ) : (
            <div className="friend-code-box">
              <output className="friend-code" aria-label="我的好友代碼">
                {code.data?.friendCode || '—'}
              </output>
              {code.data?.friendCode ? <CopyButton text={code.data.friendCode} label="複製代碼" /> : null}
            </div>
          )}
          <ErrorBox error={code.error} onRetry={code.reload} />
          <p className="muted small">好友只看得到數字（觀看時間、目標完成數、連續打卡天數、最近一次自我複習的分數），看不到你的提問、目標內容、註解，也看不到老師測驗的成績。</p>
        </Card>
        <Card title="用代碼加好友">
          <form className="stack" onSubmit={send}>
            <Field label="對方的好友代碼" error={error}>
              {(id) => <input id={id} className="input join-code-input" value={input} maxLength={10} autoComplete="off" spellCheck={false} placeholder="FF-XXXXXX" onChange={(e) => setInput(e.target.value.toUpperCase())} />}
            </Field>
            <Button variant="primary" type="submit" icon="userPlus" loading={busy} disabled={!input.trim()}>
              送出好友邀請
            </Button>
          </form>
        </Card>
      </div>

      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !data ? (
        <Spinner />
      ) : data ? (
        <>
          {data.incoming.length ? (
            <Card title={`收到的邀請（${data.incoming.length}）`}>
              <ul className="request-list">
                {data.incoming.map((request) => (
                  <li key={request.id} className="request">
                    <Avatar name={request.user.name} size={32} />
                    <span>
                      <strong>{request.user.name}</strong> 想和你成為學習好友
                    </span>
                    <span className="row">
                      <Button size="sm" variant="primary" icon="check" onClick={() => run(() => api.friends.accept(request.id), `你和 ${request.user.name} 成為好友了`)}>
                        接受
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => run(() => api.friends.dropRequest(request.id))}>
                        拒絕
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card title="大家的進度" subtitle="每分鐘自動更新">
            <ul className="friend-list">
              <FriendCard name="我" you progress={data.me} />
              {data.friends.map((friend) => (
                <FriendCard key={friend.friendshipId} name={friend.user.name} progress={friend.progress} action={<Button size="sm" variant="ghost" icon="x" aria-label={`解除好友 ${friend.user.name}`} title="解除好友" onClick={() => unfriend(friend)} />} />
              ))}
            </ul>
            {data.friends.length === 0 ? (
              <Empty icon="users" title="還沒有好友">
                把你的代碼傳給朋友，或輸入朋友的代碼，對方接受後就能互相看到進度。
              </Empty>
            ) : null}
          </Card>

          {data.outgoing.length ? (
            <Card title="等待對方接受">
              <ul className="request-list">
                {data.outgoing.map((request) => (
                  <li key={request.id} className="request">
                    <Avatar name={request.user.name} size={32} />
                    <span>
                      已邀請 <strong>{request.user.name}</strong>
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => run(() => api.friends.dropRequest(request.id), '已取消邀請')}>
                      取消邀請
                    </Button>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </>
      ) : null}
    </>
  );
}
