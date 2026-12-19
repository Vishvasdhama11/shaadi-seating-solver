const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/$/, '');
const DEFAULT_EVENT_ID = import.meta.env.VITE_EVENT_ID || 'shaadi-2026-royal-palace';

export class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isJwtExpired(token) {
  if (!token || token.startsWith('dev-')) return false;
  try {
    const parts = String(token).split('.');
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    if (!payload || !payload.exp) return false;
    return Date.now() >= payload.exp * 1000 - 15000;
  } catch {
    return false;
  }
}

function notifyAuthExpired() {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('shaadi_token');
    localStorage.removeItem('shaadi_user');
    window.dispatchEvent(new CustomEvent('shaadi:auth-expired'));
  }
}

function getAuthHeaders(path) {
  const isPublic = path.startsWith('/public/') || path.startsWith('/auth/');
  const token = isPublic ? null : localStorage.getItem('shaadi_token');
  const eventId = localStorage.getItem('shaadi_event_id') || DEFAULT_EVENT_ID;
  const headers = {
    'Content-Type': 'application/json',
    'X-Event-Id': eventId,
  };
  if (token) {
    if (isJwtExpired(token)) {
      notifyAuthExpired();
      throw new ApiError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED', null);
    }
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function request(path, options = {}) {
  const url = `${API_BASE_URL}${path}`;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), options.timeoutMs || 28000);
  const authHeaders = getAuthHeaders(path);
  let res;
  try {
    res = await fetch(url, {
      ...options,
      signal: options.signal || controller.signal,
      headers: {
        ...authHeaders,
        ...(options.headers || {}),
      },
    });
  } catch (networkErr) {
    const isTimeout = networkErr?.name === 'AbortError';
    const msg = isTimeout
      ? `Request timed out calling ${path}. Please retry.`
      : `Network error calling ${path}: ${networkErr?.message || 'Unable to reach server'}`;
    console.error(
      `[Shaadi API Network Error] ${options.method || 'GET'} ${path}: ${msg}`
    );
    throw new ApiError(msg, isTimeout ? 408 : 0, isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR', null);
  } finally {
    window.clearTimeout(timeoutId);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/') && !path.startsWith('/public/')) {
      notifyAuthExpired();
    }
    let errPayload = null;
    if (contentType.includes('application/json')) {
      errPayload = await res.json().catch(() => null);
    }
    const errObj = errPayload?.error || {};
    const message =
      res.status === 401 && !errObj.message
        ? 'Your session has expired. Please sign in again.'
        : errObj.message || `Request failed with status ${res.status}`;
    const code = res.status === 401 && !errObj.code ? 'SESSION_EXPIRED' : errObj.code || 'API_ERROR';
    console.error(
      `[Shaadi API Error] ${options.method || 'GET'} ${path} -> ${res.status} (${code}): ${message}`
    );
    throw new ApiError(message, res.status, code, errObj.details || null);
  }

  if (contentType.includes('application/json')) {
    const json = await res.json();
    return json.data !== undefined ? json.data : json;
  }
  return res;
}

export const api = {
  // Auth
  login: (payload) => request('/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  forgotPassword: (payload) =>
    request('/auth/forgot-password', { method: 'POST', body: JSON.stringify(payload) }),
  confirmForgotPassword: (payload) =>
    request('/auth/confirm-forgot-password', { method: 'POST', body: JSON.stringify(payload) }),

  // Staff Management (Admin-only via Amazon Cognito)
  listStaff: () => request('/staff'),
  createStaff: (payload) => request('/staff', { method: 'POST', body: JSON.stringify(payload) }),
  deleteStaff: (username) =>
    request(`/staff?username=${encodeURIComponent(username)}`, { method: 'DELETE' }),

  // Dashboard & Settings
  getDashboard: () => request('/dashboard'),
  getSettings: () => request('/settings'),
  updateSettings: (payload) => request('/settings', { method: 'PUT', body: JSON.stringify(payload) }),

  // Guests
  listGuests: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.family_id) qs.set('family_id', params.family_id);
    if (params.rsvp_status) qs.set('rsvp_status', params.rsvp_status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/guests${suffix}`);
  },
  getGuest: (id) => request(`/guests/${encodeURIComponent(id)}`),
  createGuest: (payload) => request('/guests', { method: 'POST', body: JSON.stringify(payload) }),
  updateGuest: (id, payload) =>
    request(`/guests/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteGuest: (id) =>
    request(`/guests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importGuests: (payload) =>
    request('/guests/import', { method: 'POST', body: JSON.stringify(payload) }),
  bulkUpdateGuests: (payload) =>
    request('/guests/bulk-update', { method: 'PUT', body: JSON.stringify(payload) }),

  // Families
  listFamilies: () => request('/families'),
  createFamily: (payload) => request('/families', { method: 'POST', body: JSON.stringify(payload) }),
  updateFamily: (id, payload) =>
    request(`/families/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  // Tables
  listTables: () => request('/tables'),
  createTable: (payload) => request('/tables', { method: 'POST', body: JSON.stringify(payload) }),
  updateTable: (id, payload) =>
    request(`/tables/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteTable: (id) =>
    request(`/tables/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Seating
  getCurrentSeating: () => request('/seating/current'),
  getSeatingHistory: () => request('/seating/history'),
  generateSeating: (payload = {}) =>
    request('/seating/generate', { method: 'POST', timeoutMs: 35000, body: JSON.stringify(payload) }),
  generateAlternatives: (payload = {}) =>
    request('/seating/alternatives', { method: 'POST', timeoutMs: 35000, body: JSON.stringify(payload) }),
  restoreSeatingPlan: (payload) =>
    request('/seating/restore', { method: 'POST', body: JSON.stringify(payload) }),
  validateSeating: (payload) =>
    request('/seating/validate', { method: 'POST', body: JSON.stringify(payload) }),
  manualUpdateSeating: (payload) =>
    request('/seating/manual-update', { method: 'POST', body: JSON.stringify(payload) }),

  // RSVP
  updateRsvp: (payload) =>
    request('/rsvp/update', {
      method: 'POST',
      timeoutMs: 35000,
      headers: {
        'Idempotency-Key':
          payload.idempotency_key ||
          `rsvp-${payload.guest_id}-${payload.rsvp_status}-${Math.floor(Date.now() / 3000)}`,
      },
      body: JSON.stringify(payload),
    }),

  // Reports
  getReportJson: () => request('/reports/seating?format=json'),
  downloadReportBlob: async (format) => {
    const res = await request(`/reports/seating?format=${encodeURIComponent(format)}`);
    if (!res || typeof res.blob !== 'function') {
      throw new ApiError('Server returned an unexpected report payload instead of a downloadable file.', 500, 'INVALID_REPORT', null);
    }
    return res.blob();
  },

  // Check-In & Walk-Ins
  checkInGuest: (payload) =>
    request('/checkin', { method: 'POST', body: JSON.stringify(payload) }),
  registerWalkIn: (payload) =>
    request('/checkin/walkin', { method: 'POST', body: JSON.stringify(payload) }),
  approveCapacityOverride: (payload) =>
    request('/checkin/approve-override', { method: 'POST', body: JSON.stringify(payload) }),
  getCheckinEvents: () => request('/checkin/events'),

  // QR Digital Seat Passes
  getQrPass: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.guest_id) qs.set('guest_id', params.guest_id);
    if (params.family_id) qs.set('family_id', params.family_id);
    return request(`/qr/pass?${qs.toString()}`);
  },
  verifyQrPass: (payload) =>
    request('/qr/verify', { method: 'POST', body: JSON.stringify(payload) }),

  // Public Token-Scoped Guest Invite, RSVP & Digital QR Pass
  getPublicInvite: (token) =>
    request(`/public/invite?token=${encodeURIComponent(token)}`),
  getPublicPass: (token) =>
    request(`/public/pass?token=${encodeURIComponent(token)}`),
  submitPublicInviteRsvp: (payload) =>
    request('/public/invite/rsvp', { method: 'POST', body: JSON.stringify(payload) }),

  // AI Assistant, Demo Scenarios & Reminders
  askAiAssistant: (payload) =>
    request('/ai/assistant', { method: 'POST', body: JSON.stringify(payload) }),
  runDemoScenario: (payload) =>
    request('/demo/scenario', { method: 'POST', body: JSON.stringify(payload) }),
  triggerReminders: () =>
    request('/reminders/trigger', { method: 'POST', body: JSON.stringify({}) }),
};
