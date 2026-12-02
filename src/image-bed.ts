import { formatNumber, t, type MessageKey } from './i18n';
import { invoke, isTauri } from '@tauri-apps/api/core';

export type ImageBedProvider = 'local' | 'picgo' | 's3' | 'github' | 'custom';
export type CustomUploadMode = 'multipart' | 'binary' | 'json-base64';

export interface ImageBedConfig {
  provider: ImageBedProvider;
  timestampRename: boolean;
  nameTemplate: string;
  fallbackToLocal: boolean;
  picgo: {
    endpoint: string;
  };
  s3: {
    endpoint: string;
    bucket: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    pathPrefix: string;
    customDomain: string;
    forcePathStyle: boolean;
  };
  github: {
    repo: string;
    branch: string;
    token: string;
    pathPrefix: string;
    customDomain: string;
  };
  custom: {
    endpoint: string;
    method: 'POST' | 'PUT';
    uploadMode: CustomUploadMode;
    fileField: string;
    headersJson: string;
    extraFieldsJson: string;
    responseUrlPath: string;
    urlPrefix: string;
  };
}

export interface HttpUploadResponse {
  status: number;
  body: string;
}

export interface ImageUploadResult {
  url: string;
  filename: string;
}

export interface StoredImageResult {
  url: string;
  filename: string;
  remote: boolean;
  provider?: ImageBedProvider;
  fallbackError?: string;
}

const STORAGE_KEY = 'nolora.image-bed';

export function defaultImageBedConfig(): ImageBedConfig {
  return {
    provider: 'local',
    timestampRename: true,
    nameTemplate: '{timestamp}-{rand}',
    fallbackToLocal: true,
    picgo: {
      endpoint: 'http://127.0.0.1:36677/upload',
    },
    s3: {
      endpoint: '',
      bucket: '',
      region: 'auto',
      accessKeyId: '',
      secretAccessKey: '',
      pathPrefix: 'nolora/{year}/{month}',
      customDomain: '',
      forcePathStyle: true,
    },
    github: {
      repo: '',
      branch: 'main',
      token: '',
      pathPrefix: 'images/{year}/{month}',
      customDomain: '',
    },
    custom: {
      endpoint: '',
      method: 'POST',
      uploadMode: 'multipart',
      fileField: 'file',
      headersJson: '{}',
      extraFieldsJson: '{}',
      responseUrlPath: 'data.url',
      urlPrefix: '',
    },
  };
}

/**
 * Starting points for common services. Where the address is the user's own server the
 * endpoint is left empty and shown as a hint: a made-up host that resolves would receive
 * the user's images.
 */
export const customPresets: Record<string, { label: string; endpointHint?: MessageKey; patch: Partial<ImageBedConfig['custom']> }> = {
  lsky: {
    get label() { return t('imageHosting.lskyPreset'); },
    endpointHint: 'imageHosting.lskyEndpointHint',
    patch: {
      endpoint: '',
      method: 'POST',
      uploadMode: 'multipart',
      fileField: 'file',
      headersJson: '{\n  "Authorization": "Bearer 你的Token",\n  "Accept": "application/json"\n}',
      extraFieldsJson: '{}',
      responseUrlPath: 'data.links.url',
      urlPrefix: '',
    },
  },
  smms: {
    label: 'SM.MS',
    patch: {
      endpoint: 'https://sm.ms/api/v2/upload',
      method: 'POST',
      uploadMode: 'multipart',
      fileField: 'smfile',
      headersJson: '{\n  "Authorization": "你的API Token"\n}',
      extraFieldsJson: '{}',
      responseUrlPath: 'data.url',
      urlPrefix: '',
    },
  },
  chevereto: {
    label: 'Chevereto',
    endpointHint: 'imageHosting.cheveretoEndpointHint',
    patch: {
      endpoint: '',
      method: 'POST',
      uploadMode: 'multipart',
      fileField: 'source',
      headersJson: '{\n  "X-API-Key": "你的API Key"\n}',
      extraFieldsJson: '{}',
      responseUrlPath: 'image.url',
      urlPrefix: '',
    },
  },
  worker: {
    get label() { return t('imageHosting.selfHostedPreset'); },
    endpointHint: 'imageHosting.customEndpointHint',
    patch: {
      endpoint: '',
      method: 'POST',
      uploadMode: 'multipart',
      fileField: 'file',
      headersJson: '{}',
      extraFieldsJson: '{}',
      responseUrlPath: 'url',
      urlPrefix: '',
    },
  },
};

const VALID_PROVIDERS: ImageBedProvider[] = ['local', 'picgo', 's3', 'github', 'custom'];

/** The credentials kept out of `localStorage`: one JSON value in the OS credential store. */
type Secrets = { s3SecretAccessKey: string; githubToken: string; customHeadersJson: string };
type SecretField = keyof Secrets;
const SECRET_KEY = 'image-bed';
const SECRET_FIELDS: readonly SecretField[] = ['s3SecretAccessKey', 'githubToken', 'customHeadersJson'];
const BLANK_SECRETS: Secrets = { s3SecretAccessKey: '', githubToken: '', customHeadersJson: '{}' };

function secretsOf(config: ImageBedConfig): Secrets {
  return {
    s3SecretAccessKey: config.s3.secretAccessKey,
    githubToken: config.github.token,
    customHeadersJson: config.custom.headersJson,
  };
}

function withSecrets(config: ImageBedConfig, secrets: Secrets): ImageBedConfig {
  return {
    ...config,
    s3: { ...config.s3, secretAccessKey: secrets.s3SecretAccessKey },
    github: { ...config.github, token: secrets.githubToken },
    custom: { ...config.custom, headersJson: secrets.customHeadersJson },
  };
}

function blankSecret(field: SecretField, value: string) {
  const text = value.trim();
  return !text || (field === 'customHeadersJson' && text.replace(/\s+/g, '') === '{}');
}

function sameSecrets(a: Secrets, b: Secrets) {
  return SECRET_FIELDS.every(field => a[field] === b[field]);
}

let unsaved: ImageBedConfig | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * Where the secrets live. `pending`: the OS store has not answered yet, so everything behaves
 * as it always did (all of it in `localStorage`). `local`: no OS store here, same behaviour.
 * `os`: `localStorage` holds the plain settings and the secrets come from `stored`.
 */
let secretMode: 'pending' | 'os' | 'local' = isTauri() ? 'pending' : 'local';
let stored: Secrets = BLANK_SECRETS;
let secretsDirty = false;
let secretWrites: Promise<void> = Promise.resolve();
let hydration: Promise<ImageBedConfig> | null = null;
// The settings state is created before the OS store answers, so it starts without the stored
// secrets. Until a field has come back holding a value, an empty one means "not loaded", not
// "the user cleared it", and must not erase what the store holds.
const delivered: Record<SecretField, boolean> = { s3SecretAccessKey: true, githubToken: true, customHeadersJson: true };

function parseStoredConfig(raw: string | null): ImageBedConfig {
  const base = defaultImageBedConfig();
  try {
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<ImageBedConfig> | null;
    if (!parsed || typeof parsed !== 'object') return base;
    const provider = VALID_PROVIDERS.includes(parsed.provider as ImageBedProvider)
      ? (parsed.provider as ImageBedProvider)
      : base.provider;
    return {
      provider,
      timestampRename: typeof parsed.timestampRename === 'boolean' ? parsed.timestampRename : base.timestampRename,
      nameTemplate: typeof parsed.nameTemplate === 'string' && parsed.nameTemplate.trim() ? parsed.nameTemplate : base.nameTemplate,
      fallbackToLocal: typeof parsed.fallbackToLocal === 'boolean' ? parsed.fallbackToLocal : base.fallbackToLocal,
      picgo: { ...base.picgo, ...(parsed.picgo ?? {}) },
      s3: { ...base.s3, ...(parsed.s3 ?? {}) },
      github: { ...base.github, ...(parsed.github ?? {}) },
      custom: {
        ...base.custom,
        ...(parsed.custom ?? {}),
        method: parsed.custom?.method === 'PUT' ? 'PUT' : 'POST',
        uploadMode:
          parsed.custom?.uploadMode === 'binary' || parsed.custom?.uploadMode === 'json-base64'
            ? parsed.custom.uploadMode
            : 'multipart',
      },
    };
  } catch {
    return base;
  }
}

function readLocalConfig(): ImageBedConfig {
  try {
    return parseStoredConfig(localStorage.getItem(STORAGE_KEY));
  } catch {
    return defaultImageBedConfig();
  }
}

/** The configuration in effect. Synchronous: the stored secrets are included once `hydrateImageBedSecrets` has loaded them. */
export function loadImageBedConfig(): ImageBedConfig {
  // Edits not yet written to storage are already the configuration in effect.
  const config = unsaved ?? readLocalConfig();
  return secretMode === 'os' ? withSecrets(config, stored) : config;
}

function parseSecrets(raw: string | null): Secrets {
  const secrets = { ...BLANK_SECRETS };
  if (!raw) return secrets;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<SecretField, unknown>> | null;
    if (parsed && typeof parsed === 'object') {
      for (const field of SECRET_FIELDS) {
        const value = parsed[field];
        if (typeof value === 'string') secrets[field] = value;
      }
    }
  } catch {
    // An unreadable entry is treated as empty; the next save replaces it.
  }
  return secrets;
}

function writeSecrets(secrets: Secrets): Promise<void> {
  const empty = SECRET_FIELDS.every(field => blankSecret(field, secrets[field]));
  return invoke<void>('store_secret', { key: SECRET_KEY, value: empty ? null : JSON.stringify(secrets) });
}

/** The OS store stopped working: go back to keeping everything in `localStorage` so nothing is lost. */
function keepSecretsLocally() {
  if (secretMode !== 'os') return;
  secretMode = 'local';
  secretsDirty = false;
  if (unsaved) unsaved = withSecrets(unsaved, stored);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(withSecrets(readLocalConfig(), stored)));
  } catch {
    // Storage is full or unavailable: the secrets stay in memory for this session.
  }
}

function persistSecrets() {
  secretsDirty = false;
  const snapshot = stored;
  // Queued so that an older value can never land after a newer one.
  secretWrites = secretWrites.then(() => {
    if (secretMode === 'os') return writeSecrets(snapshot);
  }).catch(keepSecretsLocally);
}

/** Takes the secrets of a configuration being saved into the cache that the OS store is written from. */
function absorbSecrets(config: ImageBedConfig) {
  const incoming = secretsOf(config);
  for (const field of SECRET_FIELDS) {
    const value = incoming[field];
    if (!delivered[field] && blankSecret(field, value)) continue;
    delivered[field] = true;
    if (stored[field] !== value) {
      stored = { ...stored, [field]: value };
      secretsDirty = true;
    }
  }
}

/**
 * Loads the secrets from the OS credential store and resolves with the full configuration.
 * Secrets still found in `localStorage` (an older version, or a session in which the store was
 * unavailable) are moved over; they are removed from `localStorage` only once the store has
 * accepted them. Without a usable store everything stays in `localStorage` as before.
 */
export function hydrateImageBedSecrets(): Promise<ImageBedConfig> {
  hydration ??= (async () => {
    if (secretMode !== 'pending') return loadImageBedConfig();
    try {
      const inStore = parseSecrets(await invoke<string | null>('load_secret', { key: SECRET_KEY }));
      let written = inStore;
      let fromStore: SecretField[] = [];
      // A save can slip in while the store is being written; go round again until it has what is local.
      for (let round = 0; ; round++) {
        const local = secretsOf(unsaved ?? readLocalConfig());
        const next = { ...written };
        fromStore = [];
        for (const field of SECRET_FIELDS) {
          // A secret found locally is the older installation's, or newer than the store's.
          if (!blankSecret(field, local[field])) next[field] = local[field];
          else if (!blankSecret(field, next[field])) fromStore.push(field);
        }
        if (sameSecrets(next, written)) break;
        if (round === 3) throw new Error('settings kept changing');
        await writeSecrets(next);
        written = next;
      }
      stored = written;
      for (const field of SECRET_FIELDS) delivered[field] = !fromStore.includes(field);
      secretMode = 'os';
      localStorage.setItem(STORAGE_KEY, JSON.stringify(withSecrets(readLocalConfig(), BLANK_SECRETS)));
    } catch {
      // No usable store (or it refused the write): `localStorage` still holds everything.
      if (secretMode === 'os') keepSecretsLocally();
      else secretMode = 'local';
    }
    return loadImageBedConfig();
  })();
  return hydration;
}

/** Settings state created before the store answered has empty fields where the store holds a secret. */
function withStoredSecrets(config: ImageBedConfig): ImageBedConfig {
  if (secretMode !== 'os' || SECRET_FIELDS.every(field => delivered[field])) return config;
  const secrets = secretsOf(config);
  for (const field of SECRET_FIELDS) {
    if (!delivered[field] && blankSecret(field, secrets[field])) secrets[field] = stored[field];
  }
  return withSecrets(config, secrets);
}

/** Writes pending settings to storage now: plain settings to `localStorage`, secrets to the OS store. */
export function flushImageBedConfig() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (unsaved) {
    try {
      const plain = secretMode === 'os' ? withSecrets(unsaved, BLANK_SECRETS) : unsaved;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(plain));
      unsaved = null;
    } catch {
      // Storage is full or unavailable: the settings stay in effect for this session.
    }
  }
  if (secretsDirty && secretMode === 'os') persistSecrets();
}

/**
 * Remembers the configuration. The write is delayed briefly so that typing a secret does
 * not rewrite storage on every keystroke; it is flushed when the window loses focus or closes.
 */
export function saveImageBedConfig(config: ImageBedConfig) {
  unsaved = config;
  if (secretMode === 'os') absorbSecrets(config);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushImageBedConfig, 400);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushImageBedConfig);
  window.addEventListener('blur', flushImageBedConfig);
  document.addEventListener('visibilitychange', flushImageBedConfig);
}

/** The message of anything thrown: an Error, a string, or the `{ code, message }` a Rust command rejects with. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return t('imageHosting.unknownError');
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function randomHex(bytesLen = 2): string {
  const buf = new Uint8Array(bytesLen);
  crypto.getRandomValues(buf);
  return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeStem(raw: string): string {
  const noExt = raw.replace(/\.[^.]+$/, '');
  return noExt
    .trim()
    .replace(/[/\\:*?"<>|\s]+/g, '-')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

type ImageKind = { ext: string; mime: string };

/** The image type its first bytes declare, or null when they are not a known image. */
export function sniffImageKind(bytes: Uint8Array): ImageKind | null {
  const ascii = (from: number, text: string) => text.split('').every((char, i) => bytes[from + i] === char.charCodeAt(0));
  if (bytes[0] === 0x89 && ascii(1, 'PNG')) return { ext: 'png', mime: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return { ext: 'gif', mime: 'image/gif' };
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { ext: 'webp', mime: 'image/webp' };
  if (ascii(4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === 'avif' || brand === 'avis') return { ext: 'avif', mime: 'image/avif' };
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return { ext: 'heic', mime: 'image/heic' };
  }
  if (ascii(0, 'BM')) return { ext: 'bmp', mime: 'image/bmp' };
  if (ascii(0, 'II*\0') || ascii(0, 'MM\0*')) return { ext: 'tiff', mime: 'image/tiff' };
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return { ext: 'ico', mime: 'image/x-icon' };
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).replace(/^\ufeff/, '').trimStart().toLowerCase();
  if (head.startsWith('<svg') || ((head.startsWith('<?xml') || head.startsWith('<!--')) && head.includes('<svg'))) {
    return { ext: 'svg', mime: 'image/svg+xml' };
  }
  return null;
}

/** A short, stable fingerprint of the content (FNV-1a), to tell apart files that share a name. */
function contentHash(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function inferExtension(blob: Blob, originalName?: string): ImageKind {
  const mime = (blob.type || '').toLowerCase();
  if (mime.includes('png')) return { ext: 'png', mime: 'image/png' };
  if (mime.includes('jpeg') || mime.includes('jpg')) return { ext: 'jpg', mime: 'image/jpeg' };
  if (mime.includes('gif')) return { ext: 'gif', mime: 'image/gif' };
  if (mime.includes('webp')) return { ext: 'webp', mime: 'image/webp' };
  if (mime.includes('avif')) return { ext: 'avif', mime: 'image/avif' };
  const extMatch = originalName?.toLowerCase().match(/\.(png|jpe?g|gif|webp|avif)$/);
  if (extMatch) {
    const ext = extMatch[1] === 'jpeg' ? 'jpg' : extMatch[1];
    return {
      ext,
      mime: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`,
    };
  }
  return { ext: 'png', mime: 'image/png' };
}

function expandTokens(template: string, now: Date, rand: string, stem: string): string {
  const year = String(now.getFullYear());
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const hour = pad2(now.getHours());
  const minute = pad2(now.getMinutes());
  const second = pad2(now.getSeconds());
  const timestamp = `${year}${month}${day}${hour}${minute}${second}`;
  return template
    .replaceAll('{year}', year)
    .replaceAll('{month}', month)
    .replaceAll('{day}', day)
    .replaceAll('{timestamp}', timestamp)
    .replaceAll('{rand}', rand)
    .replaceAll('{name}', stem || 'img');
}

export function buildImageFileName(
  config: ImageBedConfig,
  blob: Blob,
  originalName?: string,
  now = new Date(),
  /** What is known from the bytes: the real type, and a fingerprint for the kept original name. */
  known: { kind?: ImageKind; hash?: string } = {},
): { filename: string; mime: string } {
  const { ext, mime } = known.kind ?? inferExtension(blob, originalName);
  const rand = randomHex(2);
  const cleanOriginal = sanitizeStem(originalName || '');
  if (!config.timestampRename) {
    // Pasted images are all called "image.png": without a fingerprint each upload would
    // overwrite the last one on the remote side.
    const stem = cleanOriginal
      ? known.hash ? `${cleanOriginal}-${known.hash}` : cleanOriginal
      : `img-${expandTokens('{timestamp}', now, rand, '')}-${rand}`;
    return { filename: `${stem}.${ext}`, mime };
  }
  const tpl = (config.nameTemplate || '{timestamp}-{rand}').trim() || '{timestamp}-{rand}';
  let rendered = expandTokens(tpl, now, rand, cleanOriginal);
  rendered = rendered
    .replace(/[/\\:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!tpl.includes('{timestamp}') && !tpl.includes('{rand}')) {
    rendered = `${rendered}-${rand}`;
  }
  if (!rendered) {
    rendered = `${expandTokens('{timestamp}', now, rand, '')}-${rand}`;
  }
  return { filename: `${rendered}.${ext}`, mime };
}

export function expandPathPrefix(prefix: string, now = new Date()): string {
  return expandTokens(prefix, now, '', '')
    .replaceAll('\\', '/')
    .split('/')
    .map(segment => segment.trim())
    // `.` and `..` would be resolved away by the URL parser after the request was signed.
    .filter(segment => segment && segment !== '.' && segment !== '..')
    .join('/');
}

export function previewImageTarget(config: ImageBedConfig): string {
  const sampleBlob = new Blob([new Uint8Array([1])], { type: 'image/png' });
  const { filename } = buildImageFileName(config, sampleBlob, 'screenshot.png');
  if (config.provider === 's3') {
    const prefix = expandPathPrefix(config.s3.pathPrefix);
    return prefix ? `${prefix}/${filename}` : filename;
  }
  if (config.provider === 'github') {
    const prefix = expandPathPrefix(config.github.pathPrefix);
    return prefix ? `${prefix}/${filename}` : filename;
  }
  if (config.provider === 'local') {
    return `assets/${filename}`;
  }
  return filename;
}

export function buildMultipartBody(
  fileField: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
  extraFields: Record<string, string> = {},
): { contentType: string; body: Uint8Array } {
  const boundary = `----NoloraFormBoundary${randomHex(8)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  for (const [key, value] of Object.entries(extraFields)) {
    const safeKey = key.replace(/[\r\n"]/g, '');
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"\r\n\r\n${value}\r\n`,
      ),
    );
  }

  const safeField = (fileField || 'file').replace(/[\r\n"]/g, '');
  const safeName = filename.replace(/[\r\n"]/g, '');
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`,
    ),
  );
  chunks.push(bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const totalLength = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const body = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of chunks) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, body };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** What the host accepts for one image, and for one request body (`IMAGE_LIMIT` and `http_upload` in commands.rs). */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_BODY_BYTES = 28 * 1024 * 1024;

function megabytes(size: number) {
  return formatNumber(size / 1024 ** 2, { style: 'unit', unit: 'megabyte', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function asBlob(data: Uint8Array | Blob): Blob {
  if (data instanceof Blob) return data;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy.buffer]);
}

/** Base64 without holding the main thread: megabytes through `btoa` freeze typing and scrolling. */
export async function encodeBase64(data: Uint8Array | Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    // The browser encodes a data URL off the main thread.
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.onerror = () => reject(new Error(t('imageHosting.couldNotReadImageData')));
      reader.readAsDataURL(asBlob(data));
    });
  }
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
  // A multiple of three bytes per slice, so the pieces join without padding in between.
  const slice = 3 * 0x40000;
  let encoded = '';
  for (let at = 0; at < bytes.length; at += slice) {
    encoded += bytesToBase64(bytes.subarray(at, at + slice));
    await new Promise(resolve => setTimeout(resolve));
  }
  return encoded;
}

export function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const input = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(digest);
}

async function hmacSha256(key: Uint8Array | string, message: string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyCopy.buffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

async function defaultSendHttp(
  method: 'POST' | 'PUT',
  url: string,
  headers: Array<[string, string]>,
  body: Uint8Array | Blob,
): Promise<HttpUploadResponse> {
  const size = body instanceof Blob ? body.size : body.byteLength;
  if (isTauri()) {
    // Refused here, before megabytes are encoded only for the host to turn them away.
    if (size > MAX_BODY_BYTES) {
      throw new Error(t('imageHosting.uploadAboveLimit', { size: megabytes(size), size2: megabytes(MAX_BODY_BYTES) }));
    }
    return invoke<HttpUploadResponse>('http_upload', {
      method,
      url,
      headers,
      bodyBase64: await encodeBase64(body),
    });
  }
  const initHeaders: Record<string, string> = {};
  for (const [key, value] of headers) {
    if (key.toLowerCase() === 'host') continue;
    initHeaders[key] = value;
  }
  const response = await fetch(url, { method, headers: initHeaders, body: asBlob(body) });
  return { status: response.status, body: await response.text() };
}

async function defaultSendPicGoTemp(
  endpoint: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
): Promise<HttpUploadResponse> {
  if (isTauri()) {
    return invoke<HttpUploadResponse>('picgo_upload_temp', {
      endpoint,
      filename,
      bytesBase64: await encodeBase64(bytes),
    });
  }
  const { contentType, body } = buildMultipartBody('file', filename, mime, bytes);
  return defaultSendHttp('POST', endpoint, [['Content-Type', contentType]], body);
}

function parseJsonPath(root: unknown, path: string): string | null {
  if (!path.trim()) return null;
  const parts = path
    .trim()
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return null;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return null;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return typeof cur === 'string' && cur.trim() ? cur.trim() : null;
}

function autoExtractUrl(parsed: unknown): string | null {
  const candidates = ['url', 'data.url', 'data.links.url', 'result.0', 'image.url', 'data.link', 'link'];
  for (const candidate of candidates) {
    const value = parseJsonPath(parsed, candidate);
    if (value) return value;
  }
  return null;
}

/** Percent-encoding as RFC 3986 and AWS Signature V4 require: `!'()*` are encoded too. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

function encodeS3Path(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map(encodeSegment)
    .join('/');
}

function httpEndpoint(value: string, message: MessageKey) {
  const endpoint = value.trim();
  try {
    if (/^https?:\/\//i.test(endpoint) && new URL(endpoint).hostname) return endpoint;
  } catch { /* Report a field-specific message below. */ }
  throw new Error(t(message));
}

function s3Endpoint(value: string) {
  const endpoint = value.trim();
  try {
    const url = new URL(endpoint.includes('://') ? endpoint : 'https://' + endpoint);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { /* Report the same message in settings and during upload. */ }
  throw new Error(t('imageHosting.s3EndpointInvalid'));
}

function githubRepo(value: string) {
  const repo = value.trim().replace(/^\/+|\/+$/g, '');
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(t('imageHosting.enterGithubRepositoryAsOwnerRepo'));
  return repo;
}

export type HostField = 'endpoint' | 'repo' | 'token' | 'bucket' | 'accessKeyId' | 'secretAccessKey' | 'headersJson' | 'extraFieldsJson';

export function imageHostProblems(config: ImageBedConfig) {
  const issues: Partial<Record<HostField, string>> = {};
  function check(field: HostField, read: () => unknown) {
    try { read(); } catch (error) { issues[field] = errorMessage(error); }
  }
  switch (config.provider) {
    case 'picgo':
      check('endpoint', () => httpEndpoint(config.picgo.endpoint, 'imageHosting.enterValidPicgoServerUrlSuchAs'));
      break;
    case 'github':
      check('repo', () => githubRepo(config.github.repo));
      if (!config.github.token.trim()) issues.token = t('imageHosting.enterGithubPersonalAccessToken');
      break;
    case 's3':
      check('endpoint', () => s3Endpoint(config.s3.endpoint));
      for (const key of ['bucket', 'accessKeyId', 'secretAccessKey'] as const) {
        if (!config.s3[key].trim()) issues[key] = t('settings.fieldRequired');
      }
      break;
    case 'custom':
      check('endpoint', () => httpEndpoint(config.custom.endpoint, 'imageHosting.enterImageHostingApiUrlStartingHttp'));
      check('headersJson', () => parseJsonObject(config.custom.headersJson, t('imageHosting.customRequestHeaders')));
      check('extraFieldsJson', () => parseJsonObject(config.custom.extraFieldsJson, t('imageHosting.extraFields')));
      break;
  }
  return issues;
}

async function uploadPicGo(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
  mime: string,
): Promise<string> {
  const endpoint = httpEndpoint(config.picgo.endpoint, 'imageHosting.enterValidPicgoServerUrlSuchAs');
  const response = await defaultSendPicGoTemp(endpoint, filename, mime, bytes);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(t('imageHosting.picgoReturnedHttp', { status: response.status, response: response.body.slice(0, 160) }));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    const trimmed = response.body.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    throw new Error(t('imageHosting.picgoResponseNotValidJsonOrImage'));
  }
  if (parsed && typeof parsed === 'object' && 'success' in parsed && !(parsed as { success: unknown }).success) {
    const msg = (parsed as { message?: string }).message || t('imageHosting.checkImageHostConfigurationInPicgo');
    throw new Error(t('imageHosting.picgoUploadFailed', { value: msg }));
  }
  const url = autoExtractUrl(parsed);
  if (!url) throw new Error(t('imageHosting.picgoResponseDidNotIncludeImageUrl'));
  return url;
}

async function uploadS3(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
  mime: string,
): Promise<string> {
  const { endpoint, bucket, region, accessKeyId, secretAccessKey, pathPrefix, customDomain, forcePathStyle } = config.s3;
  if (!endpoint.trim() || !bucket.trim() || !accessKeyId.trim() || !secretAccessKey.trim()) {
    throw new Error(t('imageHosting.enterS3EndpointBucketAccessKeyId'));
  }
  const parsedUrl = s3Endpoint(endpoint);

  const prefix = expandPathPrefix(pathPrefix);
  const rawKey = prefix ? `${prefix}/${filename}` : filename;
  const encodedKey = encodeS3Path(rawKey);
  const cleanBucket = bucket.trim().replace(/^\/+|\/+$/g, '');
  const basePath = parsedUrl.pathname.replace(/\/+$/, '');

  let host: string;
  let canonicalUri: string;
  let targetUrl: string;
  if (forcePathStyle) {
    host = parsedUrl.host;
    canonicalUri = `${basePath}/${encodeSegment(cleanBucket)}/${encodedKey}`;
    targetUrl = `${parsedUrl.origin}${canonicalUri}`;
  } else {
    host = `${cleanBucket}.${parsedUrl.host}`;
    canonicalUri = `${basePath}/${encodedKey}`;
    targetUrl = `${parsedUrl.protocol}//${host}${canonicalUri}`;
  }

  const now = new Date();
  const dateStamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}`;
  const amzDate = `${dateStamp}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
  const resolvedRegion = region.trim() || 'auto';
  const payloadHash = await sha256Hex(bytes);

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${resolvedRegion}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${secretAccessKey.trim()}`, dateStamp);
  const kRegion = await hmacSha256(kDate, resolvedRegion);
  const kService = await hmacSha256(kRegion, 's3');
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signatureBytes = await hmacSha256(kSigning, stringToSign);
  const signature = toHex(signatureBytes.buffer.slice(
    signatureBytes.byteOffset,
    signatureBytes.byteOffset + signatureBytes.byteLength,
  ) as ArrayBuffer);

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await defaultSendHttp(
    'PUT',
    targetUrl,
    [
      ['Host', host],
      ['Content-Type', mime],
      ['x-amz-content-sha256', payloadHash],
      ['x-amz-date', amzDate],
      ['Authorization', authorization],
    ],
    bytes,
  );
  if (response.status < 200 || response.status >= 300) {
    throw new Error(t('imageHosting.s3UploadFailedHttp', { status: response.status, response: response.body.slice(0, 180) }));
  }

  const domain = customDomain.trim().replace(/\/+$/, '');
  if (domain) {
    const cleanDomain = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
    return `${cleanDomain}/${encodedKey}`;
  }
  return targetUrl;
}

/**
 * Uploads of this session, by the repository path first asked for. The raw address of a new file
 * can lag behind for minutes, and a private repository cannot be read back at all.
 */
const githubUploads = new Map<string, ImageUploadResult & { digest: string }>();

function rememberGithubUpload(key: string, digest: string, result: ImageUploadResult) {
  githubUploads.delete(key);
  githubUploads.set(key, { ...result, digest });
  if (githubUploads.size > 200) githubUploads.delete(githubUploads.keys().next().value!);
}

/** Whether the file already published at `url` is byte for byte the one being uploaded. */
async function sameRemoteImage(url: string, bytes: Uint8Array, digest: string): Promise<boolean> {
  try {
    let existing: Uint8Array;
    if (isTauri()) {
      // The webview CSP blocks a direct fetch; the host only hands back image content.
      existing = new Uint8Array(await invoke<ArrayBuffer>('fetch_remote_image', { url }));
    } else {
      const response = await fetch(url);
      if (!response.ok) return false;
      existing = new Uint8Array(await response.arrayBuffer());
    }
    return existing.length === bytes.length && await sha256Hex(existing) === digest;
  } catch {
    // Unreadable (a private repository, say): not known to be the same.
    return false;
  }
}

async function uploadGithub(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
): Promise<ImageUploadResult> {
  const repo = githubRepo(config.github.repo);
  const branch = config.github.branch.trim() || 'main';
  const token = config.github.token.trim();
  if (!token) {
    throw new Error(t('imageHosting.enterGithubPersonalAccessToken'));
  }
  const prefix = expandPathPrefix(config.github.pathPrefix);
  const domain = config.github.customDomain.trim().replace(/\/+$/, '');
  const keyOf = (name: string) => encodeS3Path(prefix ? `${prefix}/${name}` : name);
  const publicUrl = (encodedKey: string) => domain
    ? `${/^https?:\/\//i.test(domain) ? domain : `https://${domain}`}/${encodedKey}`
    : `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodedKey}`;
  const memoKey = `${repo}\n${branch}\n${keyOf(filename)}`;
  const digest = await sha256Hex(bytes);
  const content = await encodeBase64(bytes);

  let name = filename;
  for (let attempt = 0; ; attempt++) {
    const encodedKey = keyOf(name);
    // Assembled as a Blob so the encoded image is not copied through another string.
    const head = `{"message":${JSON.stringify(`Upload ${name} via Nolora`)},"branch":${JSON.stringify(branch)},"content":"`;
    const response = await defaultSendHttp(
      'PUT',
      `https://api.github.com/repos/${repo}/contents/${encodedKey}`,
      [
        ['Authorization', `Bearer ${token}`],
        ['Accept', 'application/vnd.github+json'],
        ['Content-Type', 'application/json'],
        ['User-Agent', 'Nolora'],
      ],
      new Blob([head, content, '"}']),
    );
    if (response.status >= 200 && response.status < 300) {
      let url = publicUrl(encodedKey);
      if (!domain) {
        try {
          const parsed = JSON.parse(response.body) as { content?: { download_url?: string } };
          if (parsed.content?.download_url) url = parsed.content.download_url;
        } catch {
          // Fallback to standard raw.githubusercontent.com path
        }
      }
      rememberGithubUpload(memoKey, digest, { url, filename: name });
      return { url, filename: name };
    }
    // Creating a file that exists is refused for want of its `sha`. With 时间戳重命名 off the name
    // is the same every time, so the same picture pasted (or tested) twice lands here.
    const taken = response.status === 422 && /\bsha\b/i.test(response.body);
    if (!taken || attempt >= 3) {
      throw new Error(t('imageHosting.githubUploadFailedHttp', { status: response.status, response: response.body.slice(0, 180) }));
    }
    if (attempt === 0) {
      const known = githubUploads.get(memoKey);
      if (known?.digest === digest) return { url: known.url, filename: known.filename };
      if (!known && await sameRemoteImage(publicUrl(encodedKey), bytes, digest)) {
        const result = { url: publicUrl(encodedKey), filename: name };
        rememberGithubUpload(memoKey, digest, result);
        return result;
      }
    }
    // Different content under this name: keep both.
    const dot = filename.lastIndexOf('.');
    name = `${filename.slice(0, dot)}-${randomHex(3)}${filename.slice(dot)}`;
  }
}

function parseJsonObject(text: string, label: string): Record<string, string> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(t('imageHosting.notValidJson', { label }));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(t('imageHosting.invalidJsonObject', { label, example: '{"key": "value"}' }));
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

async function uploadCustom(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
  mime: string,
): Promise<string> {
  const { endpoint, method, uploadMode, fileField, headersJson, extraFieldsJson, responseUrlPath, urlPrefix } = config.custom;
  const rawUrl = httpEndpoint(endpoint, 'imageHosting.enterImageHostingApiUrlStartingHttp');
  const resolvedUrl = rawUrl
    .replaceAll('{filename}', encodeURIComponent(filename))
    .replaceAll('{name}', encodeURIComponent(filename));

  const customHeaders = parseJsonObject(headersJson, t('imageHosting.customRequestHeaders'));
  const extraFields = parseJsonObject(extraFieldsJson, t('imageHosting.extraFields'));
  const headerEntries: Array<[string, string]> = Object.entries(customHeaders);
  let body: Uint8Array | Blob;

  if (uploadMode === 'binary') {
    if (!headerEntries.some(([k]) => k.toLowerCase() === 'content-type')) {
      headerEntries.push(['Content-Type', mime]);
    }
    body = bytes;
  } else if (uploadMode === 'json-base64') {
    if (!headerEntries.some(([k]) => k.toLowerCase() === 'content-type')) {
      headerEntries.push(['Content-Type', 'application/json']);
    }
    const payload = {
      ...extraFields,
      [fileField.trim() || 'file']: await encodeBase64(bytes),
      filename,
      mime,
    };
    body = new Blob([JSON.stringify(payload)]);
  } else {
    const multipart = buildMultipartBody(fileField.trim() || 'file', filename, mime, bytes, extraFields);
    const filtered = headerEntries.filter(([k]) => k.toLowerCase() !== 'content-type');
    filtered.push(['Content-Type', multipart.contentType]);
    headerEntries.length = 0;
    headerEntries.push(...filtered);
    body = multipart.body;
  }

  const response = await defaultSendHttp(method, resolvedUrl, headerEntries, body);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(t('imageHosting.imageUploadFailedHttp', { status: response.status, response: response.body.slice(0, 180) }));
  }

  let extracted: string | null = null;
  try {
    const parsed = JSON.parse(response.body);
    extracted = (responseUrlPath.trim() ? parseJsonPath(parsed, responseUrlPath) : null) ?? autoExtractUrl(parsed);
  } catch {
    const trimmed = response.body.trim();
    if (/^https?:\/\//i.test(trimmed)) extracted = trimmed;
  }

  if (!extracted) {
    if (method === 'PUT' && uploadMode === 'binary') {
      extracted = resolvedUrl;
    } else {
      throw new Error(t('imageHosting.uploadSucceededButNoImageUrlCould'));
    }
  }

  const cleanPrefix = urlPrefix.trim().replace(/\/+$/, '');
  if (cleanPrefix && !/^https?:\/\//i.test(extracted)) {
    const prefix = /^https?:\/\//i.test(cleanPrefix) ? cleanPrefix : `https://${cleanPrefix}`;
    return `${prefix}/${extracted.replace(/^\/+/, '')}`;
  }
  return extracted;
}

/** Upload an image Blob using the given image-bed configuration. */
export async function uploadToImageBed(
  given: ImageBedConfig,
  blob: Blob,
  originalName?: string,
): Promise<ImageUploadResult> {
  const config = withStoredSecrets(given);
  if (config.provider === 'local') {
    throw new Error(t('imageHosting.localStorageSelectedChooseImageHostingService'));
  }
  // Checked before anything is read or encoded; the host would only refuse it afterwards.
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error(t('imageHosting.imageAboveHostUploadLimit', { size: megabytes(blob.size), size2: megabytes(MAX_IMAGE_BYTES) }));
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Name and label the file by what it is, not by what the clipboard or extension claims:
  // an unknown type used to go up as "image/png" and never display.
  const kind = sniffImageKind(bytes);
  if (!kind) throw new Error(t('imageHosting.uploadWasCanceledBecauseImageFormatWas'));
  // The fingerprint is only part of the name when the original one is kept.
  const hash = config.timestampRename ? undefined : contentHash(bytes);
  const { filename, mime } = buildImageFileName(config, blob, originalName, new Date(), { kind, hash });
  let url: string;
  switch (config.provider) {
    case 'picgo':
      url = await uploadPicGo(config, bytes, filename, mime);
      break;
    case 's3':
      url = await uploadS3(config, bytes, filename, mime);
      break;
    case 'github':
      return uploadGithub(config, bytes, filename);
    case 'custom':
      url = await uploadCustom(config, bytes, filename, mime);
      break;
  }
  return { url, filename };
}

const TEST_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** Test the configured image bed by uploading a tiny 1x1 transparent PNG. */
export async function testImageBedConfig(
  config: ImageBedConfig,
): Promise<ImageUploadResult & { elapsedMs: number }> {
  const started = performance.now();
  const blob = new Blob([TEST_PNG_1X1], { type: 'image/png' });
  const result = await uploadToImageBed(config, blob, 'nolora-test.png');
  return { ...result, elapsedMs: Math.max(1, Math.round(performance.now() - started)) };
}

/**
 * Store a pasted/dropped/picked image according to user configuration:
 * upload with timestamped filename when an image bed is configured, or save locally
 * as the default / automatic fallback.
 */
export async function storeNoteImage(
  blob: Blob,
  originalName: string | undefined,
  saveLocal: (file: Blob, renamedFilename: string) => Promise<string>,
  configOverride?: ImageBedConfig,
): Promise<StoredImageResult> {
  const config = configOverride ?? loadImageBedConfig();
  const { filename } = buildImageFileName(config, blob, originalName);
  if (config.provider === 'local') {
    const url = await saveLocal(blob, filename);
    return { url, filename, remote: false };
  }
  try {
    const result = await uploadToImageBed(config, blob, originalName);
    return { url: result.url, filename: result.filename, remote: true, provider: config.provider };
  } catch (error) {
    const message = errorMessage(error);
    if (!config.fallbackToLocal) throw error;
    const url = await saveLocal(blob, filename);
    return { url, filename, remote: false, fallbackError: message };
  }
}
