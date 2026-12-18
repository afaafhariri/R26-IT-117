import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { logout } from './api/auth';
import { SIGNED_OUT_EVENT } from './api/client';
import { RequireAuth } from './components/RequireAuth';
import { clearLegacyRunStorage } from './state/runStore';
import { ME_KEY, useSession } from './state/session';
import { Landing } from './pages/Landing';
import { Overview } from './pages/Overview';
import { Projects } from './pages/Projects';
import { ProjectWorkspace } from './pages/ProjectWorkspace';
import { Login } from './pages/auth/Login';
import { Signup } from './pages/auth/Signup';
import { VerifyEmail } from './pages/auth/VerifyEmail';
import { ForgotPassword } from './pages/auth/ForgotPassword';
import { ResetPassword } from './pages/auth/ResetPassword';

const AUTH_PAGES = ['/login', '/signup', '/verify-email', '/forgot-password', '/reset-password'];

export default function App() {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();

  // A service call came back 401: the session timed out or was ended
  // elsewhere. Forgetting the user makes RequireAuth send them to log in.
  useEffect(() => {
    const signedOut = () => queryClient.setQueryData(ME_KEY, null);
    window.addEventListener(SIGNED_OUT_EVENT, signedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, signedOut);
  }, [queryClient]);

  const signOut = useMutation({
    mutationFn: logout,
    // Cleared even if the request fails: the user asked to be signed out here.
    // A full page load, not a client-side navigation, so nothing of theirs
    // survives in memory either (React Query's cache holds their project data).
    onSettled: () => {
      clearLegacyRunStorage();
      window.location.replace('/');
    },
  });

  const guarded = (page: ReactNode) => <RequireAuth>{page}</RequireAuth>;
  // Full-bleed pages manage their own layout gutters (landing, pipeline overview,
  // and the project workspace whose bar + stepper span edge-to-edge).
  const publicPage = pathname === '/' || pathname === '/pipeline';
  const inProject = pathname.startsWith('/projects/') && pathname !== '/projects/';
  const fullBleed = publicPage || inProject;
  const anchorBase = pathname === '/' ? '' : '/';

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand-link">
          <BrandMark />
          <div className="brand">
            BuildWise
            <small>AI architecture &amp; engineering</small>
          </div>
        </Link>
        {publicPage && (
          <nav className="topbar-nav" aria-label="Components">
            <a href={`${anchorBase}#c01`}>01. Architecture</a>
            <a href={`${anchorBase}#c02`}>02. Cost estimation</a>
            <a href={`${anchorBase}#c03`}>03. Timeline</a>
            <a href={`${anchorBase}#c04`}>04. Site performance</a>
            <Link to="/pipeline" aria-current={pathname === '/pipeline' ? 'page' : undefined}>
              Pipeline overview
            </Link>
          </nav>
        )}
        <div className="topbar-spacer" />
        <div className="topbar-meta">
          {user && !inProject && (
            <Link
              to="/projects"
              className={`btn sm-link${pathname === '/projects' ? ' primary' : ''}`}
            >
              Projects
            </Link>
          )}
          {user ? (
            <div className="account">
              <span className="who">{user.email}</span>
              <button
                className="sm"
                disabled={signOut.isPending}
                onClick={() => signOut.mutate()}
              >
                Sign out
              </button>
            </div>
          ) : (
            !AUTH_PAGES.includes(pathname) && (
              <div className="account">
                <Link to="/login" className="btn sm-link">
                  Sign in
                </Link>
                <Link to="/signup" className="btn primary sm-link">
                  Sign up
                </Link>
              </div>
            )
          )}
        </div>
      </header>

      <main className={fullBleed ? 'container bleed' : 'container'}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/pipeline" element={<Overview />} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/projects" element={guarded(<Projects />)} />
          <Route path="/projects/:projectId/*" element={guarded(<ProjectWorkspace />)} />
          <Route path="/step/*" element={<Navigate to="/projects" replace />} />
          <Route path="/review" element={<Navigate to="/projects" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

/** Bauhaus mark: an ink block cut by a terracotta quadrant. */
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" fill="var(--ink)" />
      <path d="M8 24V8a16 16 0 0 1 16 16Z" fill="var(--terra)" />
      <rect x="8" y="24" width="16" height="2" fill="var(--on-ink)" />
    </svg>
  );
}
