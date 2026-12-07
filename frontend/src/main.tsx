import {
  StrictMode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import {
  BrowserRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import './index.css';
import './styles/responsive.css';
import i18n from './i18n';
import { useTranslation } from 'react-i18next';
import { ConfigProvider, useConfig } from './ConfigContext';
import { PriceRefreshProvider } from './PriceRefreshContext';
import { AuthProvider, useAuth } from './AuthContext';
import {
  API_BASE,
  getConfig,
  logout as apiLogout,
  getStoredAuthToken,
  setApiBase,
  setAuthToken,
  UNAUTHORIZED_EVENT,
} from './api';
import { logConfigFetchFailure } from './configFetchLogging';
import LoginPage from './LoginPage';
import { UserProvider, useUser } from './UserContext';
import ErrorBoundary from './ErrorBoundary';
import DisabledFeature from './components/DisabledFeature';
import AppHeader from './components/AppHeader';
import { CHAT_WINDOW_PATH } from './utils/chatWindow';
import DemoReadOnlyBanner from './components/DemoReadOnlyBanner';
import { GlossaryProvider } from './components/GlossaryModal';
import WorkspaceTabBar from './components/WorkspaceTabBar';
import {
  RemountOnTabRefresh,
  WorkspaceTabsProvider,
} from './WorkspaceTabsContext';
import {
  applyDemoTokenFromUrl,
  clearDemoSession,
  isDemoSession,
} from './demoAuth';
import { loadStoredAuthUser, loadStoredUserProfile } from './authStorage';
import { RouteProvider } from './RouteContext';
import { registerServiceWorker } from './registerServiceWorker';
import {
  clearCognitoSession,
  cognitoLogout,
  ensureAwsUiAuth,
  extractTokenExchangeErrorReason,
  getCognitoSessionExpiresAt,
  getStoredCognitoIdToken,
  refreshCognitoSession,
  UserCancelledError,
  type AwsUiAuthConfig,
} from './awsUiAuth';
import {
  deriveBootstrapMode,
  deriveModeFromPathname,
  isAdvancedAnalyticsEnabled,
  isModeEnabled,
  standalonePageRoutes,
  standaloneRouteNeedsChrome,
} from './pageManifest';

interface BootstrapConfig {
  google_auth_enabled?: boolean | null;
  google_client_id?: string | null;
  disable_auth?: boolean;
  local_login_email?: string | null;
  allowed_emails?: string[] | null;
  awsUiAuth?: AwsUiAuthConfig;
}

const storedToken = getStoredAuthToken();
if (storedToken) setAuthToken(storedToken);

// Cap automatic config-fetch retries so a persistently failing backend
// surfaces the "Unable to load configuration" screen (with a manual Retry
// button) instead of leaving the app stuck on "Loading configuration..."
// forever. See issue #5073.
const MAX_CONFIG_FETCH_ATTEMPTS = 5;

// Populated by bootstrapRuntimeConfig before React mounts so Root can pass it
// to LoginPage for the explicit Cognito sign-in button.
let runtimeAwsUiAuth: AwsUiAuthConfig | undefined;

const App = lazy(() => import('./App.tsx'));
const ComplianceWarnings = lazy(() => import('./pages/ComplianceWarnings'));
const Goals = lazy(() => import('./pages/Goals'));
const PerformanceDiagnostics = lazy(
  () => import('./pages/PerformanceDiagnostics')
);
const ReturnComparison = lazy(() => import('./pages/ReturnComparison'));
const MetricsExplanation = lazy(() => import('./pages/MetricsExplanation'));
const SmokeTest = lazy(() => import('./pages/SmokeTest'));
// Lazy so the chat's react-markdown/remark-gfm stack stays out of the
// initial chunk (#7998); AppHeader lazy-loads the drawer the same way.
const DetachedChat = lazy(() => import('./components/DetachedChat'));
const FAMILY_MVP_ROUTE_GATES: ReadonlyArray<{
  mode: Parameters<typeof isModeEnabled>[0];
  path: string;
}> = [
  { mode: 'transactions', path: '/input' },
  { mode: 'transactions', path: '/transactions' },
  { mode: 'reports', path: '/reports' },
  { mode: 'taxtools', path: '/tax-tools' },
  { mode: 'trail', path: '/trail' },
  { mode: 'trade-compliance', path: '/trade-compliance/:owner?' },
];

const routeMarkerStyle: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  border: 0,
  opacity: 0,
  pointerEvents: 'none',
  clip: 'rect(0 0 0 0)',
  clipPath: 'inset(50%)',
  overflow: 'hidden',
};

const renderRouteMarker = (
  pathname: string,
  state: 'loading' | 'config-error' | 'auth'
) => {
  const mode = deriveModeFromPathname(pathname);
  const bootstrapMode = deriveBootstrapMode(pathname, state);

  return (
    <>
      <div
        data-route-marker="bootstrap"
        data-testid="route-bootstrap-marker"
        data-mode={bootstrapMode}
        data-pathname={pathname}
        data-route-state={state}
        style={routeMarkerStyle}
      />
      <div
        data-route-marker="active"
        data-testid="active-route-marker"
        data-mode={mode}
        data-pathname={pathname}
        data-route-state={state}
        style={routeMarkerStyle}
      />
    </>
  );
};

export function Root({
  awsUiAuth = runtimeAwsUiAuth,
}: { awsUiAuth?: AwsUiAuthConfig } = {}) {
  const { t } = useTranslation();
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<Error | null>(null);
  const [retryScheduled, setRetryScheduled] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [googleLoginEnabled, setGoogleLoginEnabled] = useState(false);
  const [clientId, setClientId] = useState('');
  const [authed, setAuthed] = useState(
    Boolean(storedToken) ||
      Boolean(getStoredCognitoIdToken()) ||
      isDemoSession()
  );
  // Distinguishes "session expired mid-use" from "never signed in yet" so the
  // sign-in wall can explain *why* it appeared instead of silently discarding
  // the user's in-progress session with no context. See issue #5183.
  const [sessionExpired, setSessionExpired] = useState(false);
  const authedRef = useRef(authed);
  useEffect(() => {
    authedRef.current = authed;
  }, [authed]);
  // Resolved awsUiAuth: starts from the /config.json-derived prop; may be
  // overridden by cfg.awsUiAuth from the backend GET /config response (which
  // is authoritative and the source that #4610 was designed to enable).
  const [resolvedAwsUiAuth, setResolvedAwsUiAuth] = useState<
    AwsUiAuthConfig | undefined
  >(awsUiAuth);
  const { setUser, setLogout, demoReadOnly, setDemoReadOnly } = useAuth();
  const { setProfile } = useUser();
  const navigate = useNavigate();
  const location = useLocation();
  const { tabs, disabledTabs } = useConfig();
  const complianceRoutesEnabled = isModeEnabled(
    'trade-compliance',
    tabs,
    disabledTabs
  );
  const advancedAnalyticsEnabled = isAdvancedAnalyticsEnabled(
    tabs,
    disabledTabs
  );
  const activeRequest = useRef<AbortController | null>(null);
  const retryTimer = useRef<number | null>(null);
  const isMounted = useRef(true);

  const clearRetryTimer = useCallback(() => {
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const logout = useCallback(() => {
    clearCognitoRefreshTimer();
    apiLogout();
    setUser(null);
    setProfile(undefined);
    setAuthed(false);
    // A deliberate, user-initiated logout is not a session expiry.
    setSessionExpired(false);
    if (isDemoSession()) {
      // A demo session has no Cognito session of its own — sending it
      // through cognitoLogout would redirect to the hosted UI, which is
      // wrong for a visitor who never signed in. Just drop the demo marker
      // and land back on the plain root.
      clearDemoSession();
      setDemoReadOnly(false);
      navigate('/');
      return;
    }
    if (resolvedAwsUiAuth?.enabled) {
      // Local session state is already cleared above; a failed hosted-UI
      // redirect (e.g. a malformed domain) must not crash the app mid-logout.
      try {
        cognitoLogout(resolvedAwsUiAuth);
      } catch (err) {
        console.error('cognitoLogout failed', err);
      }
    } else {
      navigate('/');
    }
  }, [navigate, resolvedAwsUiAuth, setDemoReadOnly, setProfile, setUser]);

  // Registered in AuthContext so any Menu instance can log out reliably even
  // if the page that mounts it forgets to thread an onLogout prop through
  // (see #4751).
  useEffect(() => {
    // Nothing to log out of when auth is off (e.g. the demo), so register no
    // logout and Menu hides the control (#11706).
    setLogout(needsAuth ? () => logout : null);
    return () => setLogout(null);
  }, [logout, needsAuth, setLogout]);

  useEffect(() => {
    if (!storedToken) return;
    const existingUser = loadStoredAuthUser();
    if (existingUser) setUser(existingUser);
    const existingProfile = loadStoredUserProfile();
    if (existingProfile) setProfile(existingProfile);
  }, [setProfile, setUser]);

  // A stored auth token can go stale independently of this component's state
  // (e.g. localStorage outlives the ~1h Cognito ID token, or outlives a
  // Cognito session sessionStorage already dropped on tab close). Without
  // this, a stale token keeps `authed` true forever, so every protected API
  // call 401s and the app just shows a "backend unavailable" retry loop
  // instead of returning to the login screen. See issue #4674.
  useEffect(() => {
    const handleUnauthorized = () => {
      clearCognitoRefreshTimer();
      clearCognitoSession();
      apiLogout();
      setUser(null);
      setProfile(undefined);
      // Only a token that was previously valid (the user was actively using
      // the app) counts as a session "expiring" — a first-time visitor with
      // no prior session should still see the plain sign-in wall.
      if (authedRef.current) setSessionExpired(true);
      setAuthed(false);
      // A demo token is short-lived by design and is never refreshed, so its
      // expiry (a 401) must land on the sign-in wall rather than looping —
      // dropping the marker here is what makes that happen.
      if (isDemoSession()) {
        clearDemoSession();
        setDemoReadOnly(false);
      }
    };
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () =>
      window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, [setDemoReadOnly, setProfile, setUser]);

  // Derive a stable boolean from the /config.json-sourced prop so the
  // useCallback dep array holds a primitive, not an object reference.
  const awsUiAuthEnabledProp =
    awsUiAuth?.enabled === true || awsUiAuth?.enabled === 'true';

  const fetchConfig = useCallback(
    (attempt = 0, { manual = false }: { manual?: boolean } = {}) => {
      if (!isMounted.current) return;

      clearRetryTimer();

      const previousController = activeRequest.current;
      const controller = new AbortController();
      activeRequest.current = controller;
      if (previousController && previousController !== controller) {
        previousController.abort();
      }

      const timeoutMs = Math.min(60000, 30000 + attempt * 10000);
      const timeoutId = window.setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      setConfigLoading(true);
      if (manual) {
        setConfigError(null);
        setRetryScheduled(false);
      }

      let shouldRetry = false;
      let retryDelay = 0;
      let nextAttempt = attempt;

      getConfig<BootstrapConfig>({ signal: controller.signal })
        .then((cfg) => {
          if (!isMounted.current || activeRequest.current !== controller)
            return;

          const configAuthEnabled = cfg.google_auth_enabled === true;
          const disableAuth = cfg.disable_auth === true;
          const configuredClientId =
            typeof cfg.google_client_id === 'string'
              ? cfg.google_client_id
              : '';
          const localLoginEmail =
            typeof cfg.local_login_email === 'string'
              ? cfg.local_login_email.trim()
              : '';
          // Backend auth semantics: null/empty allowed_emails means no allowlist
          // enforcement (allow all users). Keep this normalization explicit to
          // avoid accidental "deny all" behavior in future bootstrap guards.
          const allowedEmails = Array.isArray(cfg.allowed_emails)
            ? cfg.allowed_emails
            : [];
          void allowedEmails;

          setGoogleLoginEnabled(configAuthEnabled);
          setClientId(configuredClientId);
          // cfg.awsUiAuth (from the unauthenticated GET /config backend
          // response) is the authoritative signal that API Gateway Cognito
          // auth is required, regardless of disable_auth (which only tells
          // the Lambda to skip its own auth check — API Gateway still
          // validates the Cognito JWT before the Lambda is ever invoked).
          // Fall back to awsUiAuthEnabledProp (/config.json-derived) for
          // deployments where the backend hasn't surfaced awsUiAuth yet.
          const cfgAwsUiAuth = cfg.awsUiAuth as AwsUiAuthConfig | undefined;
          const awsUiAuthEnabled =
            cfgAwsUiAuth?.enabled === true ||
            cfgAwsUiAuth?.enabled === 'true' ||
            awsUiAuthEnabledProp;
          if (cfgAwsUiAuth) setResolvedAwsUiAuth(cfgAwsUiAuth);
          setNeedsAuth(!disableAuth || awsUiAuthEnabled);

          if (disableAuth && localLoginEmail) {
            const storedUser = loadStoredAuthUser();
            if (!storedUser || storedUser.email !== localLoginEmail) {
              setUser({ email: localLoginEmail });
            }
            const storedProfile = loadStoredUserProfile();
            if (!storedProfile || storedProfile.email !== localLoginEmail) {
              setProfile({ email: localLoginEmail });
            }
          }

          setConfigError(null);
          setRetryScheduled(false);
        })
        .catch((err) => {
          if (!isMounted.current || activeRequest.current !== controller)
            return;

          const error =
            err instanceof DOMException && err.name === 'AbortError'
              ? new Error('Request timed out while loading configuration.')
              : err instanceof Error
                ? err
                : new Error(String(err));
          setConfigError(error);
          shouldRetry = attempt + 1 < MAX_CONFIG_FETCH_ATTEMPTS;
          nextAttempt = attempt + 1;
          retryDelay = Math.min(30000, 2000 * 2 ** attempt);
          logConfigFetchFailure(err, shouldRetry);
        })
        .finally(() => {
          window.clearTimeout(timeoutId);
          const isCurrent =
            isMounted.current && activeRequest.current === controller;
          if (isCurrent) {
            activeRequest.current = null;
            setConfigLoading(false);
            setRetryScheduled(shouldRetry);
          }
          if (shouldRetry && isMounted.current) {
            retryTimer.current = window.setTimeout(() => {
              fetchConfig(nextAttempt);
            }, retryDelay);
          }
        });
    },
    [awsUiAuthEnabledProp, clearRetryTimer, setProfile, setUser]
  );

  useEffect(() => {
    isMounted.current = true;
    fetchConfig();
    return () => {
      isMounted.current = false;
      clearRetryTimer();
      activeRequest.current?.abort();
    };
  }, [clearRetryTimer, fetchConfig]);

  const handleRetry = useCallback(() => {
    fetchConfig(0, { manual: true });
  }, [fetchConfig]);

  const isPublicCreateAccountRoute = location.pathname === '/create-account';

  if (configLoading || retryScheduled) {
    return (
      <>
        {renderRouteMarker(location.pathname, 'loading')}
        <div role="status" className="app-loading">
          {retryScheduled
            ? t('mainApp.retryingConfig')
            : t('mainApp.loadingConfig')}
        </div>
      </>
    );
  }

  if (configError) {
    return (
      <>
        {renderRouteMarker(location.pathname, 'config-error')}
        <div role="alert" className="app-offline">
          <p>
            {/* Name the server when it never answered, so a stopped backend
                reads as exactly that rather than a vague config failure
                (#7788 item 1). An HTTP error means it did answer. */}
            {/^HTTP \d+/.test(configError.message)
              ? t('mainApp.configLoadFailed')
              : t('mainApp.serverUnreachable', {
                  url: API_BASE,
                  defaultValue: "Can't reach the AllotMint server at {{url}}.",
                })}
          </p>
          <p>{t('mainApp.checkConnection')}</p>
          <button type="button" onClick={handleRetry}>
            {t('common.retry')}
          </button>
        </div>
      </>
    );
  }

  if (needsAuth && !authed && !isPublicCreateAccountRoute) {
    const awsUiAuthEnabled =
      resolvedAwsUiAuth?.enabled === true ||
      resolvedAwsUiAuth?.enabled === 'true';
    const hasAnyLoginMethod =
      (googleLoginEnabled && Boolean(clientId)) || awsUiAuthEnabled;

    if (!hasAnyLoginMethod) {
      console.error(
        'Authentication is enforced but no login method is configured'
      );
      return (
        <>
          {renderRouteMarker(location.pathname, 'auth')}
          <div>{t('mainApp.googleNotConfigured')}</div>
        </>
      );
    }

    return (
      <>
        {renderRouteMarker(location.pathname, 'auth')}
        <LoginPage
          clientId={clientId}
          awsUiAuth={resolvedAwsUiAuth}
          sessionExpired={sessionExpired}
          onSuccess={() => {
            setSessionExpired(false);
            setAuthed(true);
          }}
        />
      </>
    );
  }

  return (
    <WorkspaceTabsProvider>
      {demoReadOnly && <DemoReadOnlyBanner />}
      <WorkspaceTabBar />
      <RemountOnTabRefresh>
        <ErrorBoundary key={location.pathname}>
          <Suspense fallback={<div>{t('mainApp.loading')}</div>}>
            <Routes>
              {complianceRoutesEnabled ? (
                <>
                  <Route path="/compliance" element={<ComplianceWarnings />} />
                  <Route
                    path="/compliance/:owner"
                    element={<ComplianceWarnings />}
                  />
                </>
              ) : null}
              {standalonePageRoutes.flatMap((route) => {
                if (route.routePath === '/virtual' || !route.lazyComponent) {
                  return [];
                }
                if (!isModeEnabled(route.mode, tabs, disabledTabs)) {
                  return [];
                }

                const Component = route.lazyComponent;
                // Standalone pages mount outside App.tsx's mode dispatch, so they
                // render with zero nav chrome unless the wrapper is added here
                // (or the page self-renders AppHeader like AlertSettings does).
                // /alert-settings, /support and /create-account are excluded by
                // standaloneRouteNeedsChrome (#6725).
                const needsChrome = standaloneRouteNeedsChrome(route.routePath);
                return [
                  <Route
                    key={route.routePath}
                    path={route.routePath}
                    element={
                      needsChrome ? (
                        <>
                          <AppHeader />
                          <Component />
                        </>
                      ) : (
                        <Component />
                      )
                    }
                  />,
                ];
              })}
              {FAMILY_MVP_ROUTE_GATES.flatMap(({ mode, path }) =>
                isModeEnabled(mode, tabs, disabledTabs)
                  ? []
                  : [
                      <Route
                        key={`disabled-${path}`}
                        path={path}
                        element={<DisabledFeature />}
                      />,
                    ]
              )}
              <Route path={CHAT_WINDOW_PATH} element={<DetachedChat />} />
              {/* /goals mounts outside App.tsx, so it needs the header added
                explicitly like the standalone routes above (#7813). */}
              <Route
                path="/goals"
                element={
                  <>
                    <AppHeader />
                    <Goals />
                  </>
                }
              />
              <Route path="/smoke-test" element={<SmokeTest />} />
              {advancedAnalyticsEnabled ? (
                <>
                  <Route
                    path="/performance/:owner/diagnostics"
                    element={<PerformanceDiagnostics />}
                  />
                  <Route
                    path="/returns/compare"
                    element={<ReturnComparison />}
                  />
                  <Route
                    path="/metrics-explained"
                    element={
                      <>
                        <AppHeader />
                        <MetricsExplanation />
                      </>
                    }
                  />
                </>
              ) : null}
              <Route
                path="/*"
                element={
                  <RouteProvider>
                    <App onLogout={needsAuth ? logout : undefined} />
                  </RouteProvider>
                }
              />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </RemountOnTabRefresh>
    </WorkspaceTabsProvider>
  );
}

/**
 * Hosts the glossary overlay (#11616). It needs the Router for the current
 * location and the config for the advanced-analytics gate, so it sits just
 * inside BrowserRouter and leaves Root to own routing only.
 */
function GlossaryOverlayHost({ children }: { children: ReactNode }) {
  const { tabs, disabledTabs } = useConfig();
  return (
    <GlossaryProvider
      enabled={isAdvancedAnalyticsEnabled(tabs, disabledTabs)}
    >
      {children}
    </GlossaryProvider>
  );
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element not found');

const applyCognitoIdToken = (awsUiAuth?: AwsUiAuthConfig | null): boolean => {
  // API Gateway protects /owners and every other /{proxy+} route with a Cognito
  // JWT authorizer whose audience is the UI app client ID (see
  // cdk/stacks/backend_lambda_stack.py BackendCognitoAuthorizer). That authorizer
  // matches the token's `aud` claim, which Cognito sets on the ID token (not the
  // access token). So the ID token must be sent verbatim as the
  // `Authorization: Bearer` header — exchanging it for a backend HS256 JWT (the
  // old /token/cognito flow) produced a token the gateway authorizer cannot
  // validate, returning 401 before the Lambda ran. See issue #4256.
  //
  // ensureAwsUiAuth() also returns true on the Google/local path (Cognito
  // disabled), so both values are guarded: with no clientId (not the Cognito
  // path) or no stored ID token there is nothing to apply, and we must NOT
  // disturb a backend JWT that the Google flow may have stored.
  const idToken = getStoredCognitoIdToken();
  const clientId = awsUiAuth?.clientId?.trim();
  if (!idToken || !clientId) return false;
  setAuthToken(idToken);
  return true;
};

// Refresh the Cognito ID token this far ahead of expiry so the Authorization
// header never goes stale mid-session (Cognito ID tokens last ~1h).
const COGNITO_REFRESH_BUFFER_MS = 5 * 60 * 1000;

let cognitoRefreshTimerId: number | null = null;

// Cancels any pending Cognito refresh timer so a stale refresh callback can't
// fire after logout or page unload. Idempotent.
const clearCognitoRefreshTimer = () => {
  if (cognitoRefreshTimerId !== null) {
    window.clearTimeout(cognitoRefreshTimerId);
    cognitoRefreshTimerId = null;
  }
};

const scheduleCognitoRefresh = (awsUiAuth?: AwsUiAuthConfig | null) => {
  clearCognitoRefreshTimer();
  const expiresAt = getCognitoSessionExpiresAt();
  if (expiresAt === null) return;
  // Clamp to >= 0 so an already-near-expiry session refreshes immediately
  // rather than scheduling a timer in the past.
  const delay = Math.max(0, expiresAt - Date.now() - COGNITO_REFRESH_BUFFER_MS);
  cognitoRefreshTimerId = window.setTimeout(() => {
    cognitoRefreshTimerId = null;
    void refreshCognitoSession(awsUiAuth)
      .then((idToken) => {
        if (idToken) {
          // Apply the fresh token and re-arm the timer for the new expiry.
          setAuthToken(idToken);
          scheduleCognitoRefresh(awsUiAuth);
          return;
        }
        // No refresh token / refresh rejected: drop the session so the next
        // reload restarts the hosted-UI login instead of looping on a dead token.
        console.error('Cognito token refresh failed — clearing session');
        clearCognitoSession();
        apiLogout();
      })
      .catch((error) => {
        console.error(
          'Cognito token refresh failed — clearing session:',
          error
        );
        clearCognitoSession();
        apiLogout();
      });
  }, delay);
};

window.addEventListener('beforeunload', clearCognitoRefreshTimer);

const bootstrapRuntimeConfig = async () => {
  let payload:
    | { apiBaseUrl?: unknown; awsUiAuth?: AwsUiAuthConfig }
    | undefined;
  try {
    const response = await fetch('/config.json', { cache: 'no-store' });
    if (!response.ok) return true;
    payload = (await response.json()) as {
      apiBaseUrl?: unknown;
      awsUiAuth?: AwsUiAuthConfig;
    };
  } catch (error) {
    console.warn(
      'Runtime config not loaded, using default API base URL',
      error
    );
    return true;
  }

  if (!payload) return true;

  if (typeof payload.apiBaseUrl === 'string') {
    setApiBase(payload.apiBaseUrl);
  }
  runtimeAwsUiAuth = payload.awsUiAuth;

  // A demo-token visit (/demo?token=<...>) fully replaces the Cognito/Google
  // bootstrap for this tab: it must never be sent through ensureAwsUiAuth,
  // which would redirect an unauthenticated visitor to the hosted UI —
  // exactly what a demo link is meant to skip. See issue #7410.
  if (applyDemoTokenFromUrl()) {
    return true;
  }

  const shouldRender = await ensureAwsUiAuth(payload.awsUiAuth);
  if (shouldRender) {
    try {
      if (applyCognitoIdToken(payload.awsUiAuth)) {
        // Keep the ID token fresh for the lifetime of this session.
        scheduleCognitoRefresh(payload.awsUiAuth);
      }
    } catch (error) {
      console.error('Cognito authentication failed — clearing session:', error);
      // Clear both the Cognito session (prevents infinite retry loop on next load)
      // and the stored auth token so the app renders the login page.
      clearCognitoSession();
      apiLogout();
    }
  }
  return shouldRender;
};

registerServiceWorker();

void bootstrapRuntimeConfig()
  .then((shouldRender) => {
    if (!shouldRender) return;
    createRoot(rootEl).render(
      <StrictMode>
        <HelmetProvider>
          <ConfigProvider>
            <PriceRefreshProvider>
              <AuthProvider>
                <UserProvider>
                  <BrowserRouter>
                    <GlossaryOverlayHost>
                      <Root />
                    </GlossaryOverlayHost>
                  </BrowserRouter>
                  <ToastContainer autoClose={5000} />
                </UserProvider>
              </AuthProvider>
            </PriceRefreshProvider>
          </ConfigProvider>
        </HelmetProvider>
      </StrictMode>
    );
  })
  .catch((error) => {
    console.error('AWS UI authentication bootstrap failed', error);
    if (error instanceof UserCancelledError) {
      createRoot(rootEl).render(
        <div role="alert" className="app-offline">
          <p>{i18n.t('mainApp.loginCancelled')}</p>
          <button type="button" onClick={() => window.location.reload()}>
            {i18n.t('mainApp.signIn')}
          </button>
        </div>
      );
    } else {
      const reason = extractTokenExchangeErrorReason(error);
      createRoot(rootEl).render(
        <div role="alert" className="app-offline">
          <p>{i18n.t('mainApp.authUnavailable')}</p>
          {reason && <p>{i18n.t('mainApp.signInFailed', { reason })}</p>}
          <button type="button" onClick={() => window.location.reload()}>
            {i18n.t('mainApp.signIn')}
          </button>
        </div>
      );
    }
  });
