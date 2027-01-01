const textEncoder = new TextEncoder();

export interface Ed25519KeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  /** Base64url-encoded SPKI DER public key for portable verification across Node and browser WebCrypto. */
  publicKeySpki: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = sortKeysDeep(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

/** Deterministic canonical JSON serialization with sorted keys and LF normalization. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value)).replace(/\r\n/g, '\n');
}

export async function sha256Hash(input: string | Uint8Array): Promise<string> {
  const raw = typeof input === 'string' ? textEncoder.encode(input) : input;
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}

export function randomWarrantId(prefix = 'w'): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

export async function generateEd25519KeyPair(): Promise<Ed25519KeyPair> {
  const keyPair = (await globalThis.crypto.subtle.generateKey(
    { name: 'Ed25519' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const spki = await globalThis.crypto.subtle.exportKey('spki', keyPair.publicKey);
  return {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    publicKeySpki: bytesToBase64Url(new Uint8Array(spki)),
  };
}

export async function importEd25519PublicKey(publicKeySpki: string): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'spki',
    base64UrlToBytes(publicKeySpki),
    { name: 'Ed25519' },
    true,
    ['verify'],
  );
}

export async function signPayload(payload: unknown, privateKey: CryptoKey): Promise<string> {
  const encoded = textEncoder.encode(canonicalJson(payload));
  const data = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  data.set(encoded);
  const signature = await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data);
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function verifyPayloadSignature(
  payload: unknown,
  signature: string,
  publicKeySpki: string,
): Promise<boolean> {
  try {
    const key = await importEd25519PublicKey(publicKeySpki);
    const encoded = textEncoder.encode(canonicalJson(payload));
    const data = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    data.set(encoded);
    return await globalThis.crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      base64UrlToBytes(signature),
      data,
    );
  } catch {
    return false;
  }
}

export function utf8ByteLength(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return textEncoder.encode(text).byteLength;
}
