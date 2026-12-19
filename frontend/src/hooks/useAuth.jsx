import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../services/api';

const AuthContext = createContext(null);

const AUTH_MODE = (import.meta.env.VITE_AUTH_MODE || 'local').toLowerCase();
const COGNITO_DOMAIN = (import.meta.env.VITE_COGNITO_DOMAIN || '').replace(/\/$/, '');
const COGNITO_CLIENT_ID = import.meta.env.VITE_COGNITO_CLIENT_ID || '';
const COGNITO_REDIRECT_URI =
  import.meta.env.VITE_COGNITO_REDIRECT_URI ||
  (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173');

const PKCE_VERIFIER_KEY = 'shaadi_pkce_verifier';
const PKCE_STATE_KEY = 'shaadi_pkce_state';

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomUrlSafe(byteLength = 32) {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return base64UrlEncode(buf);
}

async function generateCodeChallenge(verifier) {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token).split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

function isTokenExpired(token) {
  if (!token || token.startsWith('dev-')) return false;
  const payload = decodeJwtPayload(token);
  if (!payload || !payload.exp) return false;
  return Date.now() >= payload.exp * 1000 - 15000;
}

function resolveRoleFromClaims(claims) {
  const rawGroups = claims?.['cognito:groups'];
  const groups = Array.isArray(rawGroups)
    ? rawGroups.map((g) => String(g).toLowerCase())
    : typeof rawGroups === 'string'
      ? rawGroups.split(',').map((g) => g.trim().toLowerCase()).filter(Boolean)
      : [];

  if (groups.includes('admin') || groups.includes('shaadi-admins')) {
    return 'admin';
  }
  if (groups.includes('staff') || groups.includes('read-only')) {
    return 'staff';
  }
  const customRole = String(claims?.['custom:role'] || '').trim().toLowerCase();
  if (customRole === 'admin' || customRole === 'staff') {
    return customRole;
  }
  // Fail-closed: ungrouped Cognito users receive no dashboard access
  return null;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    const raw = localStorage.getItem('shaadi_user');
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState(() => {
    const stored = localStorage.getItem('shaadi_token');
    if (stored && isTokenExpired(stored)) {
      localStorage.removeItem('shaadi_token');
      localStorage.removeItem('shaadi_user');
      return null;
    }
    return stored;
  });
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  const clearLocalSession = useCallback(() => {
    localStorage.removeItem('shaadi_token');
    localStorage.removeItem('shaadi_user');
    sessionStorage.removeItem('shaadi_active_tab');
    sessionStorage.removeItem(PKCE_VERIFIER_KEY);
    sessionStorage.removeItem(PKCE_STATE_KEY);
    setToken(null);
    setUser(null);
  }, []);

  const logout = useCallback(() => {
    clearLocalSession();
    setAuthError('');
    if (AUTH_MODE === 'cognito' && COGNITO_DOMAIN && COGNITO_CLIENT_ID) {
      const logoutUrl = `${COGNITO_DOMAIN}/logout?client_id=${encodeURIComponent(
        COGNITO_CLIENT_ID
      )}&logout_uri=${encodeURIComponent(COGNITO_REDIRECT_URI)}`;
      window.location.assign(logoutUrl);
    }
  }, [clearLocalSession]);

  // Exchange Cognito Hosted UI OAuth2 Authorization Code + PKCE (?code=...&state=...)
  useEffect(() => {
    if (AUTH_MODE !== 'cognito' || !COGNITO_DOMAIN || !COGNITO_CLIENT_ID) return;
    if (typeof window === 'undefined') return;

    const searchParams = new URLSearchParams(window.location.search);
    const oauthErr = searchParams.get('error_description') || searchParams.get('error');
    if (oauthErr) {
      setAuthError(`Sign-in failed: ${oauthErr}`);
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    const code = searchParams.get('code');
    const returnedState = searchParams.get('state');
    if (!code) return;

    const expectedState = sessionStorage.getItem(PKCE_STATE_KEY);
    const verifier = sessionStorage.getItem(PKCE_VERIFIER_KEY);
    sessionStorage.removeItem(PKCE_STATE_KEY);
    sessionStorage.removeItem(PKCE_VERIFIER_KEY);
    window.history.replaceState({}, document.title, window.location.pathname);

    if (!expectedState || !verifier || returnedState !== expectedState) {
      setAuthError('Authentication verification failed (invalid OAuth state). Please try signing in again.');
      return;
    }

    let cancelled = false;
    (async () => {
      setLoading(true);
      setAuthError('');
      try {
        const body = new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: COGNITO_CLIENT_ID,
          code,
          redirect_uri: COGNITO_REDIRECT_URI,
          code_verifier: verifier,
        });
        const resp = await fetch(`${COGNITO_DOMAIN}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        if (!resp.ok) {
          throw new Error(`Token exchange failed (${resp.status}).`);
        }
        const tokens = await resp.json();
        const idToken = tokens.id_token;
        if (!idToken || isTokenExpired(idToken)) {
          throw new Error('Received an invalid or expired ID token from Cognito.');
        }
        const claims = decodeJwtPayload(idToken) || {};
        const role = resolveRoleFromClaims(claims);
        if (!role) {
          throw new Error(
            'Your account is not assigned to an authorized coordinator group (admin or staff). Please contact the wedding administrator.'
          );
        }
        if (cancelled) return;
        const cognitoUser = {
          sub: claims.sub || 'cognito-user',
          email: claims.email || 'coordinator@shaadi.app',
          name: claims.name || claims.email || 'Wedding Coordinator',
          role,
        };
        localStorage.setItem('shaadi_token', idToken);
        localStorage.setItem('shaadi_user', JSON.stringify(cognitoUser));
        setToken(idToken);
        setUser(cognitoUser);
      } catch (err) {
        if (!cancelled) {
          clearLocalSession();
          setAuthError(err?.message || 'Unable to complete Cognito sign-in.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [clearLocalSession]);

  useEffect(() => {
    const checkExpiry = () => {
      if (token && isTokenExpired(token)) {
        clearLocalSession();
      }
    };
    if (!token) {
      localStorage.removeItem('shaadi_user');
      return;
    }
    checkExpiry();

    const onAuthExpired = () => clearLocalSession();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkExpiry();
    };
    window.addEventListener('shaadi:auth-expired', onAuthExpired);
    window.addEventListener('focus', checkExpiry);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(checkExpiry, 30000);
    return () => {
      window.removeEventListener('shaadi:auth-expired', onAuthExpired);
      window.removeEventListener('focus', checkExpiry);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, [token, clearLocalSession]);

  const login = async ({ email, role, name }) => {
    setAuthError('');
    if (AUTH_MODE === 'cognito' && COGNITO_DOMAIN && COGNITO_CLIENT_ID) {
      const verifier = generateRandomUrlSafe(48);
      const challenge = await generateCodeChallenge(verifier);
      const state = generateRandomUrlSafe(24);
      sessionStorage.setItem(PKCE_VERIFIER_KEY, verifier);
      sessionStorage.setItem(PKCE_STATE_KEY, state);

      const url =
        `${COGNITO_DOMAIN}/oauth2/authorize?client_id=${encodeURIComponent(COGNITO_CLIENT_ID)}` +
        `&response_type=code&scope=email+openid+profile` +
        `&redirect_uri=${encodeURIComponent(COGNITO_REDIRECT_URI)}` +
        `&state=${encodeURIComponent(state)}` +
        `&code_challenge=${encodeURIComponent(challenge)}` +
        `&code_challenge_method=S256`;
      window.location.assign(url);
      return null;
    }

    setLoading(true);
    try {
      const data = await api.login({ email, role, name });
      localStorage.setItem('shaadi_token', data.token);
      localStorage.setItem('shaadi_user', JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
      return data.user;
    } finally {
      setLoading(false);
    }
  };

  const value = {
    user,
    token,
    loading,
    authError,
    authMode: AUTH_MODE,
    cognitoConfigured: Boolean(COGNITO_DOMAIN && COGNITO_CLIENT_ID),
    isAuthenticated: Boolean(token && user && !isTokenExpired(token)),
    isAdmin: user?.role === 'admin',
    login,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
