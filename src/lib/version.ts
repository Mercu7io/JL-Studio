/**
 * Application Version and Build Information
 * Centralized constant to display in Help, Footer, and update checks.
 */
declare const __APP_RELEASE_VERSION__: string | undefined;

export function formatReleaseVersion(date: Date = new Date()): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yyyy}.${mm}.${dd}`;
}

export const RELEASE_VERSION: string =
  typeof __APP_RELEASE_VERSION__ !== 'undefined' && __APP_RELEASE_VERSION__
    ? __APP_RELEASE_VERSION__
    : formatReleaseVersion();

export const APP_VERSION = '2.0';
export const APP_BUILD_DATE = 'September 2026';
