import { normalizeBookingMarketingAttribution } from './marketingAttribution';

export const MARKETING_ATTRIBUTION_MAX_LENGTH = 1024;

type Options = {
  enabled: boolean;
  purpose?: string;
  bookingSource?: string;
  value: unknown;
  schemaReady: () => Promise<boolean>;
  now?: number;
};

/** No DB readiness call for disabled, invalid or non-public metadata. */
export async function prepareBookingMarketingJson(options: Options): Promise<string | null> {
  if (!options.enabled || options.purpose === 'internal_preview' ||
      (options.bookingSource != null && options.bookingSource !== 'online')) return null;
  const normalized = normalizeBookingMarketingAttribution(options.value, options.now);
  if (!normalized) return null;
  const json = JSON.stringify(normalized);
  if (json.length > MARKETING_ATTRIBUTION_MAX_LENGTH) return null;
  try {
    return await options.schemaReady() ? json : null;
  } catch {
    return null;
  }
}
