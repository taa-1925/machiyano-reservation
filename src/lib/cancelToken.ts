import crypto from "node:crypto";

const getSecret = () => {
  const secret = import.meta.env.APPROVAL_SECRET || process.env.APPROVAL_SECRET;
  if (!secret) throw new Error("APPROVAL_SECRET is not configured");
  return secret;
};

export function createReleaseSignature(slot: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(`release:${slot}`)
    .digest("hex");
}

export function verifyReleaseSignature(slot: string, sig: string): boolean {
  if (!slot || !sig) return false;
  const expected = createReleaseSignature(slot);
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(sig, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}
