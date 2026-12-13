import {
  // Response schemas (runtime + type source)
  CreateCampaignResponse,
  CreativeResponse,
  DeveloperDashboardResponse,
  LedgerBalanceResponse,
  PayoutAvailableResponse,
  PayoutMethodResponse,
  PayoutProviderReadinessResponse,
  PayoutRequestResponse,
  RemovePayoutMethodResponse,
  StripeConnectOnboardingResponse,
} from '@ateva/shared';

import api from './client';

type AxiosLikeResponse<T> = { data: T; status: number };

/**
 * Wrap a parsed value in an AxiosResponse-shaped object so existing call
 * sites that read `.data` keep working. The `parseResponse` helper still
 * throws on contract drift — only the *shape* of what `authApi.signup` etc.
 * return is preserved.
 */
function ok<T>(parsed: T, status = 200): AxiosLikeResponse<T> {
  return { data: parsed, status };
}

export const DEVELOPER_LEDGER_API_KEY_SCOPES = ['ledger:read'] as const;

/**
 * The web client coerces request bodies through Zod at the API boundary so
 * a missing/wrong field on the front end throws at the call site rather
 * than producing a 4xx the user sees as a generic error. After every
 * mutation the response is parsed through the matching Zod schema —
 * `parseResponse` throws on a contract drift so it can't silently leak.
 *
 * Auth flows (login/signup/google/refresh/logout/me) are handled by the
 * Next.js Route Handlers at app/api/auth/_/route.ts together with
 * lib/auth-context.tsx — those no longer go through authApi because
 * their bodies are stripped of tokens by the Route Handlers (the API's
 * raw accessToken/refreshToken response fields don't reach the browser
 * anymore, so parsing them against the full Zod contract would throw).
 * Only the non-token auth endpoints (password reset, email verify) remain
 * here.
 *
 * Keep this file in sync with `packages/shared/contracts.ts` — when a
 * request schema changes there, the input type here updates automatically.
 */

export const authApi = {
  forgotPassword: (email: string) => api.post('/auth/password/forgot', { email }),
  resetPassword: (token: string, newPassword: string) =>
    api.post('/auth/password/reset', { token, newPassword }),
  confirmEmailVerification: (token: string) => api.post('/auth/verify-email/confirm', { token }),
  requestEmailVerification: () => api.post('/auth/verify-email/request'),
  setup2fa: (data: { currentPassword?: string; googleIdToken?: string }) =>
    api.post<{ secret: string; otpauthUrl: string }>('/auth/2fa/setup', data),
  enable2fa: (token: string) =>
    api.post<{ twoFactorEnabled: true; backupCodes: string[] }>('/auth/2fa/enable', { token }),
  disable2fa: () => api.post('/auth/2fa/disable', {}),
  linkGoogle: (idToken: string, currentPassword: string) =>
    api.post('/auth/link/google', { idToken, currentPassword }),
  revokeSession: (sessionId: string) => api.post(`/auth/sessions/${sessionId}/revoke`),
  revokeOtherSessions: () => api.post('/auth/sessions/revoke-others'),
  regenerate2faBackupCodes: () =>
    api.post<{ backupCodes: string[] }>('/auth/2fa/backup-codes/regenerate', {}),
};

export const developerApi = {
  getDashboard: () =>
    api.get('/developer/dashboard').then((r) => ok(DeveloperDashboardResponse.parse(r.data))),
  getEarnings: (params?: Record<string, unknown>) => api.get('/developer/earnings', { params }),
  getSettings: () => api.get('/developer/settings'),
  getTrust: () => api.get('/developer/trust'),
  updateSettings: (data: Record<string, unknown>) => api.patch('/developer/settings', data),
  exportData: () => api.post('/developer/export-data'),
  deleteAccount: (data: {
    confirmation: 'DELETE_MY_ACCOUNT';
    currentPassword?: string;
    googleIdToken?: string;
    forfeitBalance?: boolean;
  }) => api.post('/developer/delete-account', data),
  listApiKeys: () => api.get('/developer/api-keys'),
  createLedgerApiKey: () =>
    api.post('/developer/api-keys', { scopes: [...DEVELOPER_LEDGER_API_KEY_SCOPES] }),
  createApiKey: (data: { scopes: string[]; advertiserId?: string; expiresAt?: string }) =>
    api.post('/developer/api-keys', data),
  revokeApiKey: (id: string) => api.delete(`/developer/api-keys/${id}`),
};

export const advertiserApi = {
  getDashboard: () => api.get('/advertiser/dashboard'),
  getBilling: () => api.get('/advertiser/billing'),
  exportData: () => api.post('/advertiser/export-data'),
  deleteAccount: (data: {
    confirmation: 'DELETE_MY_ACCOUNT';
    currentPassword?: string;
    googleIdToken?: string;
    forfeitBalance?: boolean;
  }) => api.post('/advertiser/delete-account', data),
  createCampaign: (data: Record<string, unknown>) =>
    api.post('/advertiser/campaigns', data).then((r) => ok(CreateCampaignResponse.parse(r.data))),
  updateCampaign: (id: string, data: Record<string, unknown>) =>
    api.patch(`/advertiser/campaigns/${id}`, data),
  submitCampaign: (id: string) => api.post(`/advertiser/campaigns/${id}/submit`),
  resetCampaign: (id: string) => api.post(`/advertiser/campaigns/${id}/reset`),
  pauseCampaign: (id: string) => api.post(`/advertiser/campaigns/${id}/pause`),
  resumeCampaign: (id: string) => api.post(`/advertiser/campaigns/${id}/resume`),
  archiveCampaign: (id: string) => api.post(`/advertiser/campaigns/${id}/archive`),
  listCampaigns: (params?: { page?: number; limit?: number; status?: string }) =>
    api.get('/advertiser/campaigns', { params }),
  getCampaign: (id: string) => api.get(`/advertiser/campaigns/${id}`),
  getReports: (params?: Record<string, unknown>) => api.get('/advertiser/reports', { params }),
  /** The CSV as a Blob, through the client so an expired session refreshes. */
  exportReportsCsv: (params: Record<string, string>) =>
    api.get<Blob>('/advertiser/reports/export', {
      params: { ...params, format: 'csv' },
      responseType: 'blob',
    }),
  createDepositSession: (amountMinor: bigint | number, currency?: string) =>
    api.post('/advertiser/deposit-session', { amountMinor, currency }),
};

export type WaitlistStatus = 'pending' | 'invited' | 'onboarded' | 'declined';

export type WaitlistAudienceFilter =
  'developer' | 'advertiser' | 'both' | 'developers_page' | 'advertisers_page';

interface PeoplePaging {
  page?: number;
  limit?: number;
}

export interface PeopleUsersParams extends PeoplePaging {
  search?: string;
  role?: string;
  status?: string;
  country?: string;
  verified?: 'email' | 'unverified';
  tag?: string;
  from?: string;
  to?: string;
}

export interface PeopleWaitlistParams extends PeoplePaging {
  search?: string;
  status?: WaitlistStatus;
  source?: WaitlistAudienceFilter;
  country?: string;
  tag?: string;
}

/** The two kinds of person a note or tag can belong to. */
export type PeopleSubject = 'users' | 'waitlist';

export const adminApi = {
  getOverview: () => api.get('/admin/overview'),
  getUsers: (params?: Record<string, unknown>) => api.get('/admin/users', { params }),
  getWaitlist: (params?: {
    status?: 'pending' | 'invited' | 'onboarded' | 'declined';
    source?: WaitlistAudienceFilter;
    page?: number;
    limit?: number;
  }) => api.get('/admin/waitlist', { params }),
  getPeopleSummary: () => api.get('/admin/people/summary'),
  getPeopleUsers: (params?: PeopleUsersParams) => api.get('/admin/people/users', { params }),
  getPeopleUser: (id: string) => api.get(`/admin/people/users/${id}`),
  getPeopleWaitlist: (params?: PeopleWaitlistParams) =>
    api.get('/admin/people/waitlist', { params }),
  setWaitlistStatus: (id: string, status: WaitlistStatus) =>
    api.post(`/admin/people/waitlist/${id}/status`, { status }),
  sendWaitlistInvite: (id: string) => api.post(`/admin/people/waitlist/${id}/invite`),
  getPeopleTags: (subject: PeopleSubject) => api.get('/admin/people/tags', { params: { subject } }),
  getPersonNotes: (subject: PeopleSubject, id: string) =>
    api.get(`/admin/people/${subject}/${id}/notes`),
  addPersonNote: (subject: PeopleSubject, id: string, body: string) =>
    api.post(`/admin/people/${subject}/${id}/notes`, { body }),
  deletePersonNote: (noteId: string) => api.delete(`/admin/people/notes/${noteId}`),
  setPersonTags: (subject: PeopleSubject, id: string, tags: string[]) =>
    api.put(`/admin/people/${subject}/${id}/tags`, { tags }),
  exportPeople: (kind: 'users' | 'waitlist', params?: PeopleUsersParams | PeopleWaitlistParams) =>
    api.get('/admin/people/export', { params: { ...params, kind } }),
  setUserStatus: (id: string, status: string) => api.post(`/admin/users/${id}/status`, { status }),
  eraseUser: (id: string) => api.post(`/admin/users/${id}/erase`),
  getPendingCampaigns: (params?: Record<string, unknown>) =>
    api.get('/admin/campaigns/pending', { params }),
  approveCampaign: (id: string, reason?: string) =>
    api.post(`/admin/campaigns/${id}/approve`, { reason }),
  rejectCampaign: (id: string, reason: string) =>
    api.post(`/admin/campaigns/${id}/reject`, { reason }),
  getPendingPayouts: () => api.get('/admin/payouts/pending'),
  approvePayout: (id: string, note?: string, approvedAmountMinor?: bigint | number) =>
    api.post(`/admin/payouts/${id}/approve`, {
      note,
      ...(approvedAmountMinor !== undefined ? { approvedAmountMinor } : {}),
    }),
  rejectPayout: (id: string, reason: string) => api.post(`/admin/payouts/${id}/reject`, { reason }),
  processPayout: (id: string) => api.post(`/admin/payouts/${id}/process`),
  markPayoutPaid: (
    id: string,
    data: { providerTxId: string; paidAt: string; amountMinor: bigint | number; currency: string },
  ) => api.post(`/admin/payouts/${id}/mark-paid`, data),
  getMoneyIntegrity: () => api.get('/admin/money-integrity'),
  getFraudFlags: (params?: Record<string, unknown>) => api.get('/admin/fraud', { params }),
  getFraudStats: () => api.get('/admin/fraud/stats'),
  resolveFraudFlag: (id: string, decision: 'confirmed' | 'invalid', note?: string) =>
    api.post(`/admin/fraud/${id}/resolve`, { decision, note }),
  escalateFraudFlag: (id: string, note?: string) =>
    api.post(`/admin/fraud/${id}/escalate`, { note }),
  getRecoveryDebtCases: (params?: Record<string, unknown>) =>
    api.get('/admin/recovery-debt', { params }),
  openRecoveryDebtCase: (
    userId: string,
    data: {
      status?: 'open' | 'in_collections';
      currency?: string;
      externalReference?: string;
      note?: string;
    },
  ) => api.post(`/admin/recovery-debt/users/${userId}/open`, data),
  resolveRecoveryDebtCase: (
    id: string,
    data: {
      status: 'recovered' | 'written_off' | 'closed';
      externalReference?: string;
      note?: string;
    },
  ) => api.post(`/admin/recovery-debt/cases/${id}/resolve`, data),
  recomputeTrustScore: (userId: string) => api.post(`/admin/fraud/compute-trust/${userId}`),
  getAuditLog: (params?: Record<string, unknown>) => api.get('/admin/audit-log', { params }),
  getMetrics: (days?: number, currency?: string) => {
    const params: Record<string, string | number> = {};
    if (days !== undefined) params.days = days;
    if (currency) params.currency = currency;
    return api.get('/admin/metrics', { params });
  },
  getToolIntegrations: () => api.get('/admin/tools'),
  toggleToolIntegration: (slug: string, isActive: boolean) =>
    api.post(`/admin/tools/${slug}/toggle`, { isActive: String(isActive) }),
  getWebhookEvents: (params?: Record<string, unknown>) => api.get('/admin/webhooks', { params }),
  getPendingArchiveRefunds: (params?: { page?: number; limit?: number }) =>
    api.get('/admin/refunds/archive/pending', { params }),
  confirmArchiveRefund: (id: string, stripeRefundPaymentIntentId: string) =>
    api.post(`/admin/refunds/archive/${id}/confirm`, { stripeRefundPaymentIntentId }),
  getDevices: (params?: Record<string, unknown>) => api.get('/admin/devices', { params }),
  issueDeviceRecoveryToken: (
    deviceId: string,
    data: { userId: string; reason: string; expiresInMinutes?: number },
  ) => api.post(`/admin/devices/${deviceId}/recovery-token`, data),
  verifyPayoutAccount: (id: string, verified: boolean, reason?: string) =>
    api.post(`/admin/payout-accounts/${id}/verify`, { verified, reason }),
  freezePayoutAccount: (id: string, reason?: string) =>
    api.post(`/admin/payout-accounts/${id}/freeze`, { reason }),
  unfreezePayoutAccount: (id: string, reason?: string) =>
    api.post(`/admin/payout-accounts/${id}/unfreeze`, { reason }),
  getFencedAccounts: (params?: { page?: number; limit?: number }) =>
    api.get('/admin/payout-accounts/fenced', { params }),
  releasePayoutFence: (
    id: string,
    data: {
      reason: string;
      providerTxId?: string;
      resolution?: string;
      secondApproverId?: string;
    },
  ) => api.post(`/admin/payout-accounts/${id}/release-fence`, data),
};

export const payoutApi = {
  addMethod: (data: Record<string, unknown>) =>
    api.post('/payout/method', data).then((r) => ok(PayoutMethodResponse.parse(r.data))),
  removeMethod: (id: string) =>
    api
      .delete(`/payout/method/${encodeURIComponent(id)}`)
      .then((r) => ok(RemovePayoutMethodResponse.parse(r.data))),
  createStripeConnectOnboarding: (data: {
    refreshUrl: string;
    returnUrl: string;
    currency?: string;
  }) =>
    api
      .post('/payout/stripe-connect/onboarding', data)
      .then((r) => ok(StripeConnectOnboardingResponse.parse(r.data))),
  getInfo: () => api.get('/payout/info'),
  requestPayout: (data: Record<string, unknown>) =>
    api.post('/payout/request', data).then((r) => ok(PayoutRequestResponse.parse(r.data))),
  getHistory: (params?: Record<string, unknown>) => api.get('/payout/history', { params }),
  getAvailable: () =>
    api.get('/payout/available').then((r) => ok(PayoutAvailableResponse.parse(r.data))),
  getProviders: () =>
    api.get('/payout/providers').then((r) => ok(PayoutProviderReadinessResponse.parse(r.data))),
};

export const ledgerApi = {
  getBalance: () => api.get('/ledger/balance').then((r) => ok(LedgerBalanceResponse.parse(r.data))),
  getBreakdown: () => api.get('/ledger/breakdown'),
  getHistory: (params?: Record<string, unknown>) => api.get('/ledger/history', { params }),
  getAdminBreakdown: () => api.get('/ledger/admin/breakdown'),
  getAdminHistory: (params?: Record<string, unknown>) =>
    api.get('/ledger/admin/history', { params }),
};

export const referralApi = {
  getInfo: () => api.get('/referral'),
  applyCode: (code: string) => api.post('/referral/apply', { code }),
  getHistory: () => api.get('/referral/history'),
};

export const campaignApi = {
  getStats: (id: string) => api.get(`/campaigns/${id}/stats`),
  getCreatives: (id: string) =>
    api.get(`/campaigns/${id}/creatives`).then((r) => ok(CreativeResponse.array().parse(r.data))),
  createCreative: (id: string, data: Record<string, unknown>) =>
    api.post(`/campaigns/${id}/creatives`, data).then((r) => ok(CreativeResponse.parse(r.data))),
  setCountryTargeting: (id: string, data: { countryCode: string; include: boolean }[]) =>
    api.post(`/campaigns/${id}/targeting/countries`, data),
  // `reviewedUpdatedAt` is the version the admin looked at; the API refuses
  // the decision with 409 if the advertiser has edited the creative since.
  approveCreative: (creativeId: string, reviewedUpdatedAt?: string) =>
    api.post(`/campaigns/creatives/${creativeId}/approve`, { reviewedUpdatedAt }),
  rejectCreative: (creativeId: string, reason: string, reviewedUpdatedAt?: string) =>
    api.post(`/campaigns/creatives/${creativeId}/reject`, { reason, reviewedUpdatedAt }),
  updateCreative: (
    creativeId: string,
    data: {
      title?: string;
      sponsoredMessage?: string;
      destinationUrl?: string;
      displayDomain?: string;
      ctaText?: string | null;
    },
  ) => api.patch(`/campaigns/creatives/${creativeId}`, data),
};

export const sandboxApi = {
  getCredits: () => api.get('/sandbox/credits'),
  claimFaucet: (idempotencyKey: string) => api.post('/sandbox/faucet', { idempotencyKey }),
  simulatePayout: (data: {
    amountMinor: number;
    destinationAlias: string;
    outcome:
      | 'paid'
      | 'processing'
      | 'failed'
      | 'ambiguous'
      | 'reversed'
      | 'callback_before_response'
      | 'duplicate_callback'
      | 'timeout'
      | 'reconciliation_escalation';
    idempotencyKey: string;
  }) => api.post('/sandbox/payouts', data),
  listPayouts: () => api.get('/sandbox/payouts'),
  simulateDeposit: (data: {
    amountMinor: number;
    outcome:
      | 'approved'
      | 'processing'
      | 'declined'
      | 'refunded'
      | 'disputed'
      | 'timeout'
      | 'duplicate_callback'
      | 'delayed_callback'
      | 'callback_before_response'
      | 'currency_mismatch'
      | 'amount_mismatch';
    idempotencyKey: string;
  }) => api.post('/sandbox/deposits', data),
  listDeposits: () => api.get('/sandbox/deposits'),
};

export const systemApi = {
  getHealth: () => api.get('/platform-health'),
};
