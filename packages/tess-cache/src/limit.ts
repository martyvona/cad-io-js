// How large a browser's cache may grow: a share of the storage the browser grants the page, within a floor and a cap
// by the kind of device (the user's choice: 5 % of the quota, at least 256 MiB, at most 1 GiB on desktops and 256
// MiB on phones and tablets). A fixed limit smaller than a model makes every reload mesh again what didn't fit.

/** The share of the storage quota a cache takes. */
export const STORAGE_FRACTION = 0.05;
/** The least a cache takes, whatever the quota (the fixed limit before). */
export const STORAGE_FLOOR = 256 * 2 ** 20;
/** The most on desktops. */
export const STORAGE_CAP = 2 ** 30;
/** The most on phones and tablets. */
export const STORAGE_CAP_HANDHELD = 256 * 2 ** 20;

/** What `navigator.storage.estimate()` gives (StorageEstimate), or undefined where there's no estimate. */
export type StorageEstimator = () => Promise<{ quota?: number } | undefined>;

const browserEstimate: StorageEstimator = async () => (globalThis as { navigator?: { storage?: {
  estimate?: () => Promise<{ quota?: number }> } } }).navigator?.storage?.estimate?.();

/**
 * The cache's limit in bytes: STORAGE_FRACTION of the quota `estimate` gives (the browser's by default), at least
 * STORAGE_FLOOR, at most STORAGE_CAP (STORAGE_CAP_HANDHELD where `handheld`: a phone or tablet). Where there's no
 * estimate (none offered, it fails, or no quota in it), STORAGE_FLOOR.
 */
export async function storageLimit(handheld: boolean, estimate: StorageEstimator = browserEstimate):
  Promise<number> {
  let quota: number | undefined;
  try {
    quota = (await estimate())?.quota;
  } catch {
    quota = undefined;
  }
  if (quota === undefined || !Number.isFinite(quota) || quota <= 0) return STORAGE_FLOOR;
  const cap = handheld ? STORAGE_CAP_HANDHELD : STORAGE_CAP;
  return Math.min(cap, Math.max(STORAGE_FLOOR, Math.floor(STORAGE_FRACTION * quota)));
}
