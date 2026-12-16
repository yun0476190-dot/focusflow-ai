import { Leaderboard } from './pages/student/Leaderboard.jsx';
import { WatchHistory } from './pages/student/WatchHistory.jsx';
import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { getSession, setSession, subscribeSession } from './lib/session.js';
import { Link, matchPath, navigate, useLocation } from './lib/router.jsx';
import { Layout } from './components/Layout.jsx';
import { Empty, Spinner } from './components/ui.jsx';
import { AdminLoginPage, LoginPage, RegisterPage } from './pages/auth/AuthPages.jsx';
import { StudentCourses, StudentHome } from './pages/student/StudentHome.jsx';
import { CourseStudy } from './pages/student/CourseStudy.jsx';
import { LinePage } from './pages/student/LinePage.jsx';
import { FocusPage } from './pages/student/FocusPage.jsx';
import { ShortsWall } from './pages/student/ShortsWall.jsx';
import { Planner } from './pages/student/Planner.jsx';
import { Quizzes } from './pages/student/Quizzes.jsx';
import { Friends } from './pages/student/Friends.jsx';
import { TeacherHome } from './pages/teacher/TeacherHome.jsx';
import { CourseList } from './pages/teacher/Courses.jsx';
import { CourseManage } from './pages/teacher/CourseManage.jsx';
import { ShortsStudio } from './pages/teacher/ShortsStudio.jsx';
import { AdminActivity, AdminFeedback, AdminHome, AdminSystem, AdminUsers, AdminVideos } from './pages/admin/Admin.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';

function useSession() {
  const [session, setState] = useState(getSession);
  useEffect(() => subscribeSession(setState), []);
  return session;
}

function Redirect({ to }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

function NotFound() {
  return (
    <Empty icon="alert" title="找不到這個頁面" action={<Link to="/" className="btn btn-primary">回首頁</Link>}>
      網址可能有誤，或您的角色沒有權限使用此功能。
    </Empty>
  );
}

/** Route table per role: [pattern, render(params, user, search)] — first match wins. */
const COMMON = [
  ['/profile', (p, user) => <ProfilePage user={user} />],
  ['/shorts', () => <ShortsWall />],
];

const ROUTES = {
  student: [
    ['/', (p, user) => <StudentHome user={user} />],
    ['/courses', () => <StudentCourses />],
    ['/courses/:courseId', (p, user) => <CourseStudy key={p.courseId} courseId={p.courseId} user={user} />],
    ['/focus', () => <FocusPage />],
    ['/planner', () => <Planner />],
    ['/quizzes', () => <Quizzes />],
    ['/friends', () => <Friends />],
    ['/leaderboard', () => <Leaderboard />],
    ['/history', () => <WatchHistory />],
    ['/line', (p, user) => <LinePage user={user} />],
    ...COMMON,
  ],
  teacher: [
    ['/', (p, user) => <TeacherHome user={user} />],
    ['/courses', (p, user) => <CourseList user={user} />],
    ['/courses/:courseId', (p, user, search) =>
      new URLSearchParams(search).get('view') === 'study' ? (
        <CourseStudy key={`study-${p.courseId}`} courseId={p.courseId} user={user} />
      ) : (
        <CourseManage key={p.courseId} courseId={p.courseId} user={user} />
      ),
    ],
    ['/studio', () => <ShortsStudio />],
    ...COMMON,
  ],
  admin: [
    ['/', (p, user, search) => (new URLSearchParams(search).get('course') ? <TeacherHome user={user} /> : <Redirect to="/admin" />)],
    ['/admin', () => <AdminHome />],
    ['/admin/users', (p, user) => <AdminUsers user={user} />],
    ['/admin/courses', (p, user) => <CourseList user={user} />],
    ['/admin/courses/:courseId', (p, user) => <CourseManage key={p.courseId} courseId={p.courseId} user={user} />],
    ['/courses/:courseId', (p, user, search) =>
      new URLSearchParams(search).get('view') === 'study' ? (
        <CourseStudy key={`study-${p.courseId}`} courseId={p.courseId} user={user} />
      ) : (
        <Redirect to={`/admin/courses/${p.courseId}`} />
      ),
    ],
    ['/courses', () => <Redirect to="/admin/courses" />],
    ['/admin/videos', () => <AdminVideos />],
    ['/admin/activity', () => <AdminActivity />],
    ['/admin/feedback', () => <AdminFeedback />],
    ['/admin/system', () => <AdminSystem />],
    ['/studio', () => <ShortsStudio />],
    ...COMMON,
  ],
};

function resolve(role, path, user, search) {
  for (const [pattern, render] of ROUTES[role] || []) {
    const params = matchPath(pattern, path);
    if (params) return render(params, user, search);
  }
  return <NotFound />;
}

export default function App() {
  const session = useSession();
  const { path, search } = useLocation();
  const [checked, setChecked] = useState(false);

  // Re-validate the stored token once per load and refresh the user (role, name, avatar).
  useEffect(() => {
    if (!session) {
      setChecked(true);
      return;
    }
    let alive = true;
    api.auth
      .me()
      .then((user) => alive && setSession({ token: session.token, user }))
      .catch(() => {
        /* a 401 already cleared the session; network errors keep the cached user */
      })
      .finally(() => alive && setChecked(true));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.token]);

  if (!session) {
    if (path === '/register') return <RegisterPage />;
    if (path.startsWith('/admin')) return path === '/admin/login' ? <AdminLoginPage /> : <Redirect to="/admin/login" />;
    if (path !== '/login') return <Redirect to="/login" />;
    return <LoginPage />;
  }
  if (!checked) return <Spinner label="正在驗證登入狀態…" />;

  const { user } = session;
  if (path === '/login' || path === '/register' || path === '/admin/login') return <Redirect to={user.role === 'admin' ? '/admin' : '/'} />;

  return <Layout user={user}>{resolve(user.role, path, user, search)}</Layout>;
}
