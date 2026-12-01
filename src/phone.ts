/** Digits only, with country code. Throws if it can't be a phone number. */
export function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (digits.length < 10) {
    throw new Error(`"${input}" no parece un número de teléfono con código de país`);
  }
  return digits;
}

/**
 * Comparison key for a normalized phone. Mexican mobiles show up both as
 * 52 1 XXXXXXXXXX (old format, still used by many WhatsApp accounts) and
 * 52 XXXXXXXXXX; both map to the same key.
 */
export function phoneKey(digits: string): string {
  if (digits.length === 13 && digits.startsWith("521")) return "52" + digits.slice(3);
  return digits;
}

/** Digits of a WhatsApp user JID ("5215512345678@s.whatsapp.net" or with ":device"). */
export function jidToPhone(jid: string): string {
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "");
}
