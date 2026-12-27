import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { OrganizationProvider } from './contexts/OrganizationContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { LanguageProvider, useLanguage } from './contexts/LanguageContext';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { MachinesPage } from './pages/MachinesPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SettingsPage } from './pages/SettingsPage';
import { ConversationsPage } from './pages/ConversationsPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { MemberActivityPage } from './pages/MemberActivityPage';
import { ChatPage } from './pages/ChatPage';
import { DevReportsPage } from './pages/DevReportsPage';
import { TeamPage } from './pages/TeamPage';
import { SitesPage } from './pages/SitesPage';
import { FeaturesPage } from './pages/FeaturesPage';
import { AuthCallbackPage } from './pages/AuthCallbackPage';
import { LitePage } from './pages/LitePage';
import { PortalPage } from './pages/PortalPage';
import { PortalDocsPage } from './pages/PortalDocsPage';
import { PortalNewsPage } from './pages/PortalNewsPage';
import { UsagePage } from './pages/UsagePage';
import { TasksPage } from './pages/TasksPage';
import { UsageSignagePage } from './pages/UsageSignagePage';
import { ResponseSharePage } from './pages/ResponseSharePage';
import { NotificationBanner } from './components/NotificationBanner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resolveNextTarget, redirectToManager } from './lib/managerRedirect';
import { sanitizeNextPath, buildLoginPath } from './lib/portal-rules';

/**
 * 認証済みページのコンテンツ
 * ChatPage は常時マウントし、display:none で表示/非表示を制御する。
 * これにより画面遷移時にメッセージ state や WebSocket 接続が維持される。
 */
function ProtectedContent() {
  const location = useLocation();
  const isChatRoute = location.pathname === '/chat';

  return (
    <OrganizationProvider>
    <Layout>
      {/* ChatPage: 常時マウント、/chat 以外では非表示 */}
      <div style={{ display: isChatRoute ? undefined : 'none' }}>
        <ChatPage />
      </div>
      {/*
        他のページ: /chat 時は非表示。
        ErrorBoundary でラップし、1 ページのレンダー例外（例: Machine.managementInfo のような
        DB/Agent 由来の未検証 JSON）が Layout（ヘッダー・ナビ）ごと巻き込んで全画面を白くしないようにする。
        `key={location.pathname}` でパス遷移ごとに boundary を作り直し、別ページへ移動すれば
        エラー表示が自動的にリセットされるようにする。
      */}
      {!isChatRoute && (
        <ErrorBoundary key={location.pathname}>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/conversations" element={<ConversationsPage />} />
            <Route path="/knowledge" element={<KnowledgePage />} />
            <Route path="/activity" element={<MemberActivityPage />} />
            <Route path="/usage" element={<UsagePage />} />
            <Route path="/tasks" element={<TasksPage />} />
            <Route path="/dev-reports" element={<DevReportsPage />} />
            <Route path="/machines" element={<MachinesPage />} />
            <Route path="/sites" element={<SitesPage />} />
            <Route path="/features" element={<FeaturesPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </ErrorBoundary>
      )}
      <NotificationBanner />
    </Layout>
    </OrganizationProvider>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const { t } = useLanguage();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
        <div className="text-[var(--text-muted)]">{t('common.loading')}</div>
      </div>
    );
  }

  if (!user) {
    // トップ（/）を未ログインで開いたらポータルへ。深いリンク（/knowledge 等）は
    // ログイン後に元の場所へ戻れるよう next 付きでログイン画面へ送る。
    if (location.pathname === '/' || location.pathname === '') {
      return <Navigate to="/portal" replace />;
    }
    return <Navigate to={buildLoginPath(location.pathname + location.search)} replace />;
  }

  return <>{children}</>;
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const { t } = useLanguage();
  const [searchParams] = useSearchParams();
  const nextTarget = resolveNextTarget(searchParams.get('next'));
  const nextPath = sanitizeNextPath(searchParams.get('next'));

  // ログイン済みで /login?next=manager を開いた場合も即座に manager へ遷移する。
  // managerRedirect トグルはここでは見ない（「ログイン成功の瞬間だけ」発火させ、
  // app.devrelay.io を直接開く導線を常に残すため）。
  useEffect(() => {
    if (!loading && user && nextTarget === 'manager') {
      redirectToManager();
    }
  }, [loading, user, nextTarget]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
        <div className="text-[var(--text-muted)]">{t('common.loading')}</div>
      </div>
    );
  }

  if (user) {
    if (nextTarget === 'manager') {
      // redirectToManager() が発火するまでの一瞬、ローディング表示を維持する
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg-base)]">
          <div className="text-[var(--text-muted)]">{t('common.loading')}</div>
        </div>
      );
    }
    return <Navigate to={nextPath ?? '/'} replace />;
  }

  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicRoute>
            <LoginPage />
          </PublicRoute>
        }
      />
      <Route
        path="/register"
        element={
          <PublicRoute>
            <RegisterPage />
          </PublicRoute>
        }
      />
      {/* ポータル（ログイン不要）。マニュアル・インストール案内・各機能への入口。ログイン状態で表示を出し分ける */}
      <Route
        path="/portal"
        element={
          <ErrorBoundary>
            <PortalPage />
          </ErrorBoundary>
        }
      />
      {/* ポータル P1: 資料ページ（ログイン不要）。DEVRELAY_PORTAL_DIR の PDF を分類ごとに一覧 */}
      <Route
        path="/portal/docs"
        element={
          <ErrorBoundary>
            <PortalDocsPage />
          </ErrorBoundary>
        }
      />
      {/* ポータル: 更新情報の詳細ページ（ログイン不要）。一覧は 1 行、使い方などの説明はここで読む */}
      <Route
        path="/portal/news/:id"
        element={
          <ErrorBoundary>
            <PortalNewsPage />
          </ErrorBoundary>
        }
      />
      {/* Usage サイネージ（ログイン不要・token 必須）。ProtectedContent の外に置き、ヘッダー・ChatPage の WebSocket を持たない全画面表示にする */}
      <Route
        path="/signage/usage"
        element={
          <ErrorBoundary>
            <UsageSignagePage />
          </ErrorBoundary>
        }
      />
      {/* 応答の書式サイクル: AI 応答の公開共有リンク（ログイン不要）。ProtectedContent の外に置き、
          ヘッダー・ChatPage の WebSocket を持たない全画面表示にする（UsageSignagePage と同じ理由） */}
      <Route
        path="/s/:token"
        element={
          <ErrorBoundary>
            <ResponseSharePage />
          </ErrorBoundary>
        }
      />
      {/* Google OAuth コールバック（認証状態に関係なくアクセス可能） */}
      <Route path="/auth/callback" element={<AuthCallbackPage />} />
      {/*
        Lite シェル L2: `/lite` は `ProtectedContent`（:33 以降）の外にある兄弟ルート。
        意図的にこの位置に置いている（順序への依存ではなく「ProtectedContent の外である」ことが本質）。
        `ProtectedContent` は ChatPage を常時マウントするため、内側に置くと `/lite` を開いた瞬間に
        ChatPage の WebSocket と Lite の WebSocket が同一 chatId で衝突し無限再接続ループになる
        （詳細は ~/.claude/plans/quizzical-zooming-flute.md :104-122）。
        `ProtectedRoute` は useAuth/useLanguage のみに依存し OrganizationProvider を要求しないため、
        認証ガードだけを安全に再利用できる（F5 対策）。
      */}
      <Route
        path="/lite"
        element={
          <ProtectedRoute>
            <ErrorBoundary>
              <LitePage />
            </ErrorBoundary>
          </ProtectedRoute>
        }
      />
      {/* 認証済み: 全 protected routes を ProtectedContent でラップ */}
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <ProtectedContent />
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <AuthProvider>
          <LanguageProvider>
            {/* 最外周の最終防御。ページ単位の ErrorBoundary（ProtectedContent 内）が本命だが、
                Provider 自体の描画例外等それより外側で起きうる例外もここで受け止める */}
            <ErrorBoundary>
              <AppRoutes />
            </ErrorBoundary>
          </LanguageProvider>
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}
