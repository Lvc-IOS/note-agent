const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MASK = (1n << 80n) - 1n;

const cryptoObj = globalThis.crypto;
if (!cryptoObj) {
  throw new Error('Web Crypto API not available');
}

let lastTime = 0;
let lastRandom = 0n;

function random80(): bigint {
  const bytes = new Uint8Array(10);
  cryptoObj.getRandomValues(bytes);
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  return value;
}

export function ulid(): string {
  let now = Date.now();
  if (now < lastTime) now = lastTime;

  let rnd: bigint;
  if (now === lastTime) {
    rnd = (lastRandom + 1n) & MASK;
    if (rnd === 0n) {
      now = lastTime + 1;
      rnd = random80();
    }
  } else {
    rnd = random80();
  }

  lastTime = now;
  lastRandom = rnd;

  let remaining = (BigInt(now) << 80n) | rnd;
  let result = '';
  for (let i = 0; i < 26; i++) {
    result = ALPHABET[Number(remaining & 31n)] + result;
    remaining >>= 5n;
  }
  return result;
}
