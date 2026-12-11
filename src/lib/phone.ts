// Shared by client and server.

/** Normalize user input to E.164. Assumes North America for bare 10-digit numbers. */
export function toE164(input: string): string | null {
  const s = input.trim();
  const digits = s.replace(/\D/g, "");
  if (s.startsWith("+")) return digits.length >= 8 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits.length >= 8 ? `+${digits}` : null;
}

export function formatPhone(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/**
 * Format a partially typed dial string for display: "4155550142" → "(415) 555-0142",
 * "14155550142" / "+14155550142" → "+1 (415) 555-0142". Other countries and feature codes (*, #) stay unformatted.
 */
export function formatAsYouType(raw: string): string {
  if (/[*#]/.test(raw)) return raw;
  const intl = raw.startsWith("+");
  let digits = raw.replace(/\D/g, "");
  if (intl && !digits.startsWith("1")) return `+${digits}`;
  // North American numbers never start with 1, so a leading 1 is always the country code
  const country = digits.startsWith("1") && (intl || digits.length > 1);
  if (country) digits = digits.slice(1);
  if (digits.length > 10) return raw;
  const prefix = country ? "+1 " : intl ? "+" : "";
  if (digits.length <= 3) return prefix + digits;
  if (digits.length <= 6) return `${prefix}(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `${prefix}(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
