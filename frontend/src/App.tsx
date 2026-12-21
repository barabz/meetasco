import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import Loader from './components/Loader';
import Splash from './components/Splash';
import DialogHost from './components/DialogHost';
import { afterLoginPath } from './utils/afterLogin';

// Every page loads only when opened, so the first visit downloads just the page being shown.
const LoginPage = lazy(() => import('./pages/LoginPage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const BoardDetailPage = lazy(() => import('./pages/BoardDetailPage'));
const CalendarPage = lazy(() => import('./pages/CalendarPage'));
const MembersPage = lazy(() => import('./pages/MembersPage'));
const InvitePage = lazy(() => import('./pages/InvitePage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const BillingPage = lazy(() => import('./pages/BillingPage'));
const LandingPage = lazy(() => import('./pages/LandingPage'));
const FeedbackPage = lazy(() => import('./pages/FeedbackPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const TasksHistoryPage = lazy(() => import('./pages/TasksHistoryPage'));
const ConnectAuthorizePage = lazy(() => import('./pages/ConnectAuthorizePage'));

/** After an explicit logout go to the landing page; otherwise (expired link, deep link) ask to sign in. */
const signedOutTarget = () => (sessionStorage.getItem('meetasco_signed_out') ? '/' : '/login');

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  return isAuthenticated ? <>{children}</> : <Navigate to={signedOutTarget()} replace />;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  if (!isAuthenticated) return <Navigate to={signedOutTarget()} replace />;
  return user?.is_admin || user?.is_support ? <>{children}</> : <Navigate to="/" replace />;
}

function AppRoutes() {
  const { isAuthenticated } = useAuth();
  const { pathname } = useLocation();
  // the splash sits outside Suspense so it shows at once and covers the landing page's code loading
  const landing = pathname === '/welcome' || (pathname === '/' && !isAuthenticated);
  return (
    <>
    {landing && <Splash />}
    <DialogHost />
    <Suspense fallback={<Loader size="lg" label="Loading" className="loading-state" />}>
    <Routes>
      <Route path="/login" element={isAuthenticated ? <Navigate to={afterLoginPath()} replace /> : <LoginPage />} />
      <Route path="/connect/authorize" element={<ConnectAuthorizePage />} />
      <Route path="/" element={isAuthenticated ? <HomePage /> : <LandingPage />} />
      <Route path="/welcome" element={<LandingPage />} />
      <Route path="/calendar" element={<ProtectedRoute><CalendarPage /></ProtectedRoute>} />
      <Route path="/members" element={<ProtectedRoute><MembersPage /></ProtectedRoute>} />
      <Route path="/boards/:id" element={<ProtectedRoute><BoardDetailPage /></ProtectedRoute>} />
      <Route path="/invite/:token" element={<ProtectedRoute><InvitePage /></ProtectedRoute>} />
      <Route path="/billing" element={<ProtectedRoute><BillingPage /></ProtectedRoute>} />
      <Route path="/feedback" element={<ProtectedRoute><FeedbackPage /></ProtectedRoute>} />
      <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
      <Route path="/activity" element={<ProtectedRoute><ActivityPage /></ProtectedRoute>} />
      <Route path="/tasks" element={<ProtectedRoute><TasksHistoryPage /></ProtectedRoute>} />
      <Route path="/admin" element={<AdminRoute><AdminPage /></AdminRoute>} />
      <Route path="/admin/:tab" element={<AdminRoute><AdminPage /></AdminRoute>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
