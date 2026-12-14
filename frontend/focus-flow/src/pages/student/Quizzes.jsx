import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { navigate, useQueryParam } from '../../lib/router.jsx';
import { PageHeader, Tabs } from '../../components/ui.jsx';
import { QuizPanel } from './QuizPanel.jsx';
import { SelfReview } from './SelfReview.jsx';

/** "測驗" in the side menu: the teachers' quizzes of every course, and the student's own review. */
export function Quizzes() {
  useDocumentTitle('測驗');
  const tab = useQueryParam('tab') === 'review' ? 'review' : 'teacher';
  const quizzes = useAsync(() => api.quizzes.mine(), []);
  const todo = (quizzes.data || []).filter((q) => q.status === 'published' && !q.mine).length;

  return (
    <>
      <PageHeader title="測驗" subtitle="老師出的隨堂測驗都在這裡，也可以讓 AI 依你的學習內容出題複習" />
      <Tabs
        label="測驗種類"
        tabs={[
          { value: 'teacher', label: '老師的測驗', icon: 'quiz', count: todo || null },
          { value: 'review', label: '自我複習', icon: 'sparkle' },
        ]}
        value={tab}
        onChange={(value) => navigate(value === 'review' ? '/quizzes?tab=review' : '/quizzes', { replace: true })}
      />
      {tab === 'review' ? (
        <SelfReview />
      ) : (
        <QuizPanel state={quizzes} isStudent onJump={({ courseId, videoId, startSec }) => navigate(`/courses/${courseId}?video=${videoId}&t=${Math.floor(startSec || 0)}`)} />
      )}
    </>
  );
}
