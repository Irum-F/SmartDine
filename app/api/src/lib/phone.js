// +919876543210 → +91******3210: the only form a phone number ever takes on screens and in logs
export const maskPhone = (e164 = '') =>
  e164.length > 7 ? `${e164.slice(0, 3)}${'*'.repeat(e164.length - 7)}${e164.slice(-4)}` : '***';