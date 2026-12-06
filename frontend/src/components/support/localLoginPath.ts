/** Anchor of the "Local login override" setting on the Support page. */
export const LOCAL_LOGIN_ANCHOR = 'local-login-override';

/**
 * Where DataAdmin's recovery link points (#11638). It must stay reachable
 * signed out on a local install with sign-in off; main.supportRoute.test.tsx
 * asserts that for this exact path.
 */
export const LOCAL_LOGIN_RECOVERY_PATH = `/support#${LOCAL_LOGIN_ANCHOR}`;
