import crypto from 'crypto';

function getMasterKeyBytes(): Buffer {
  const raw = process.env.IOT_HMAC_MASTER_KEY || process.env.JWT_SECRET || 'tembox-dev-fallback-key';
  return crypto.createHash('sha256').update(raw).digest();
}

export function hashSha256(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

export function generateRandomHmacSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function encryptDeviceSecret(plainSecret: string): string {
  const key = getMasterKeyBytes();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptDeviceSecret(stored: string | null | undefined): string | null {
  if (!stored || !stored.startsWith('enc:')) return null;
  const parts = stored.split(':');
  if (parts.length !== 4) return null;
  try {
    const key = getMasterKeyBytes();
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const ciphertext = Buffer.from(parts[3], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function deriveLegacyHmacSecret(deviceId: string): string {
  const raw = process.env.IOT_HMAC_MASTER_KEY || process.env.JWT_SECRET || 'tembox-dev-fallback-key';
  return crypto.createHmac('sha256', raw).update(deviceId.trim().toUpperCase()).digest('hex');
}

export interface PendingHandshakeEntry {
  deviceCode: string;
  pinHash: string;
  pinExpiresAt: string;
  firmwareVersion: string;
  hmacSecretEnc?: string;
  secretClaimed?: boolean;
  isPaired?: boolean;
  userId?: string;
  boxName?: string;
}

export function getHandshakeCache(): Map<string, PendingHandshakeEntry> {
  const g = globalThis as unknown as { __TEMBOX_HANDSHAKE_CACHE__?: Map<string, PendingHandshakeEntry> };
  if (!g.__TEMBOX_HANDSHAKE_CACHE__) {
    g.__TEMBOX_HANDSHAKE_CACHE__ = new Map<string, PendingHandshakeEntry>();
  }
  return g.__TEMBOX_HANDSHAKE_CACHE__;
}
