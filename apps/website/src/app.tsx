import { NotFoundPage } from "@/components/not-found-page.tsx";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";

import { SessionEnding, SessionLoading } from "@/features/auth/components/session-feedback.tsx";
import { IndexRoute } from "@/features/auth/routes/index-route.tsx";
import { PrivateRoute } from "@/features/auth/routes/private-route.tsx";
import { PublicOnlyRoute } from "@/features/auth/routes/public-only-route.tsx";

const AppShell = lazy(() => import("@/app/layouts/app-shell.tsx"));
const DesignSystemPage = import.meta.env.DEV
  ? lazy(() => import("@/features/design-system/design-system-page.tsx"))
  : null;
const IdentityPage = import.meta.env.DEV
  ? lazy(() => import("@/features/design-system/identity-page.tsx"))
  : null;
const ProposalsPage = import.meta.env.DEV
  ? lazy(() => import("@/features/design-system/proposals-page.tsx"))
  : null;
const PublicPagePreview = import.meta.env.DEV
  ? lazy(() => import("@/features/landing/landing-page.tsx"))
  : null;
const LegalPage = lazy(() => import("@/features/legal/legal-page.tsx"));
const McpOauthConsentPage = lazy(
  () => import("@/features/ai-agents/pages/mcp-oauth-consent-page.tsx"),
);
const AccountOptionsPage = lazy(() => import("@/features/legal/account-options-page.tsx"));
const DashboardPage = lazy(() => import("@/features/dashboard/pages/dashboard-page.tsx"));
const StonePage = lazy(() => import("@/features/stone/pages/stone-page.tsx"));
const StudyMetricsPage = lazy(() => import("@/features/study-metrics/study-metrics-page.tsx"));
const LoginPage = lazy(() => import("@/features/auth/pages/login-page.tsx"));
const RegisterPage = lazy(() => import("@/features/auth/pages/register-page.tsx"));
const VerifyEmailPage = lazy(() => import("@/features/auth/pages/verify-email-page.tsx"));
const ForgotPasswordPage = lazy(() => import("@/features/auth/pages/forgot-password-page.tsx"));
const ResetPasswordPage = lazy(() => import("@/features/auth/pages/reset-password-page.tsx"));
const ProjectListPage = lazy(() => import("@/features/projects/pages/project-list-page.tsx"));
const FlashcardCollectionListPage = lazy(
  () => import("@/features/flashcards/pages/flashcard-collection-list-page.tsx"),
);
const FlashcardCollectionPage = lazy(
  () => import("@/features/flashcards/pages/flashcard-collection-page.tsx"),
);
const FlashcardPracticePage = lazy(
  () => import("@/features/flashcards/pages/flashcard-practice-page.tsx"),
);
const QuizCollectionListPage = lazy(
  () => import("@/features/quizzes/pages/quiz-collection-list-page.tsx"),
);
const QuizCollectionPage = lazy(() => import("./features/quizzes/pages/quiz-collection-page.tsx"));
const QuizAttemptPage = lazy(() => import("./features/quizzes/pages/quiz-attempt-page.tsx"));
const ProjectDetailPage = lazy(() => import("@/features/projects/pages/project-detail-page.tsx"));
const ProjectWorkspaceLayout = lazy(
  () => import("@/features/documents/components/project-workspace-layout.tsx"),
);
const DocumentEditorPage = lazy(
  () => import("@/features/documents/pages/document-editor-page.tsx"),
);
const AccountSettingsLayout = lazy(
  () => import("@/features/account-settings/pages/account-settings-layout.tsx"),
);
const AccountSectionPage = lazy(
  () => import("@/features/account-settings/pages/account-section-page.tsx"),
);
const SecuritySectionPage = lazy(
  () => import("@/features/account-settings/pages/security-section-page.tsx"),
);
const StudySectionPage = lazy(
  () => import("@/features/account-settings/pages/study-section-page.tsx"),
);
const AppearanceSectionPage = lazy(
  () => import("@/features/account-settings/pages/appearance-section-page.tsx"),
);
const UsageSectionPage = lazy(
  () => import("@/features/account-settings/pages/usage-section-page.tsx"),
);
const AgentsSectionPage = lazy(
  () => import("@/features/account-settings/pages/agents-section-page.tsx"),
);
const DataSectionPage = lazy(
  () => import("@/features/account-settings/pages/data-section-page.tsx"),
);

export const App = () => (
  <Suspense fallback={<SessionLoading />}>
    <Routes>
      <Route element={<IndexRoute />} index />
      <Route element={<LegalPage />} path="termos" />
      <Route element={<LegalPage />} path="termos/:version" />
      <Route element={<LegalPage />} path="privacidade" />
      <Route element={<LegalPage />} path="privacidade/:version" />
      <Route element={<PublicOnlyRoute />}>
        <Route element={<LoginPage />} path="login" />
        <Route element={<RegisterPage />} path="register" />
        <Route element={<ForgotPasswordPage />} path="forgot-password" />
      </Route>
      <Route element={<VerifyEmailPage />} path="verify-email" />
      <Route element={<ResetPasswordPage />} path="reset-password" />
      <Route element={<SessionEnding />} path="signing-out" />
      <Route element={<PrivateRoute />}>
        {PublicPagePreview && <Route element={<PublicPagePreview />} path="system/public" />}
        {IdentityPage && <Route element={<IdentityPage />} path="system/identidade" />}
        {DesignSystemPage && <Route element={<LoginPage />} path="system/login" />}
        {DesignSystemPage && <Route element={<RegisterPage />} path="system/register" />}
        <Route element={<AccountOptionsPage />} path="account-options" />
        <Route element={<McpOauthConsentPage />} path="oauth/authorize" />
        <Route element={<AppShell />}>
          {DesignSystemPage && <Route element={<DesignSystemPage />} path="system" />}
          {ProposalsPage && <Route element={<ProposalsPage />} path="system/propostas" />}
          <Route element={<DashboardPage />} path="dashboard" />
          <Route element={<StonePage />} path="stone" />
          <Route element={<StudyMetricsPage />} path="statistics" />
          <Route element={<ProjectListPage />} path="documents" />
          <Route element={<FlashcardCollectionListPage />} path="flashcards" />
          <Route element={<FlashcardCollectionPage />} path="flashcards/:collectionId" />
          <Route element={<QuizCollectionListPage />} path="quizzes" />
          <Route element={<QuizCollectionPage />} path="quizzes/:collectionId" />
          <Route element={<QuizAttemptPage />} path="quizzes/:collectionId/attempts/:attemptId" />
          <Route element={<AccountSettingsLayout />} path="settings">
            <Route element={<Navigate replace to="account" />} index />
            <Route element={<AccountSectionPage />} path="account" />
            <Route element={<SecuritySectionPage />} path="security" />
            <Route element={<StudySectionPage />} path="study" />
            <Route element={<AppearanceSectionPage />} path="appearance" />
            <Route element={<UsageSectionPage />} path="usage" />
            <Route element={<AgentsSectionPage />} path="agents" />
            <Route element={<DataSectionPage />} path="data" />
          </Route>
          <Route
            element={<FlashcardPracticePage />}
            path="flashcards/:collectionId/practice/:sessionId"
          />
          <Route
            element={<FlashcardPracticePage />}
            path="documents/:projectId/practice/:sessionId"
          />
          <Route element={<ProjectWorkspaceLayout />} path="documents/:projectId">
            <Route element={<ProjectDetailPage />} index />
            <Route element={<DocumentEditorPage />} path="document/:documentId" />
          </Route>
          {/* Unknown addresses explain themselves instead of silently landing on the home page. */}
          <Route element={<NotFoundPage />} path="*" />
        </Route>
      </Route>
    </Routes>
  </Suspense>
);
