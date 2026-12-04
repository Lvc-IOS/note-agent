function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256Hex(data: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(data));
  return bufferToHex(digest);
}

export async function hmacSha256Hex(secret: string, data: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return bufferToHex(signature);
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

export async function signWebhook(secret: string, body: string, t?: number): Promise<string> {
  const timestamp = t ?? Math.floor(Date.now() / 1000);
  const signature = await hmacSha256Hex(secret, `${timestamp}.${body}`);
  return `t=${timestamp},v1=${signature}`;
}

export async function verifyWebhookSignature(
  secret: string,
  header: string,
  rawBody: string,
  nowSec?: number,
  toleranceSec = 300
): Promise<boolean> {
  const parts = header.split(',');
  let timestamp: number | undefined;
  let signature: string | undefined;

  for (const part of parts) {
    const [key, ...rest] = part.trim().split('=');
    const value = rest.join('=');
    if (key === 't') timestamp = Number(value);
    else if (key === 'v1') signature = value;
  }

  if (timestamp === undefined || signature === undefined || Number.isNaN(timestamp)) {
    return false;
  }

  const now = nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > toleranceSec) {
    return false;
  }

  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  const actualBytes = new TextEncoder().encode(signature.toLowerCase());
  const expectedBytes = new TextEncoder().encode(expected.toLowerCase());
  return timingSafeEqual(actualBytes, expectedBytes);
}
