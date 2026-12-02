// Accepts "98765 43210", "098765 43210", "+91 98765-43210" or "919876543210" → "+919876543210", or null
export function normalizePhone(input, defaultCountry = '91') {
  let digits = String(input ?? '').replace(/[^\d+]/g, '');
  if (/^0\d{10}$/.test(digits)) digits = digits.slice(1); // a leading trunk 0
  const e164 = digits.startsWith('+') ? digits : digits.length === 10 ? `+${defaultCountry}${digits}` : `+${digits}`;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}