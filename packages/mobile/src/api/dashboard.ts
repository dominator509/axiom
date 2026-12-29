import { getCrashReports, getDigests, getOrgSettings, getUiLocale } from './endpoints';

/** Catalog key for a partial or complete dashboard-load failure. */
export const DASHBOARD_LOAD_ERROR = 'mobile.dashboardLoadFailed';

/** Load independent panels without discarding successful responses. Role checks
 * here avoid unavailable controls; the API remains the authorization boundary. */
export async function loadDashboard(role: string | null) {
  const [settings, digests, crashReports, uiLocale] = await Promise.allSettled([
    role === 'owner' ? getOrgSettings() : Promise.resolve(null),
    getDigests(),
    getCrashReports(),
    getUiLocale(),
  ]);
  const hasLoadError = [settings, digests, crashReports, uiLocale]
    .some(result => result.status === 'rejected');
  return {
    settings: settings.status === 'fulfilled' ? settings.value : null,
    digests: digests.status === 'fulfilled' ? digests.value.data : null,
    crashReports: crashReports.status === 'fulfilled' ? crashReports.value.data : null,
    uiLocale: uiLocale.status === 'fulfilled' ? uiLocale.value : null,
    error: hasLoadError ? DASHBOARD_LOAD_ERROR : null,
  };
}
