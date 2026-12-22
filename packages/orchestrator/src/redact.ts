// Takes secrets out of text before it is stored or posted.
const MASK = "[redacted]";

const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
];

export type Redact = (text: string) => string;

/** Masks the known secret shapes, and each of `known` wherever it appears. */
export function createRedactor(known: readonly string[]): Redact {
  return (text) => {
    let out = text;
    for (const secret of known) out = out.replaceAll(secret, MASK);
    for (const pattern of PATTERNS) out = out.replace(pattern, MASK);
    return out;
  };
}
