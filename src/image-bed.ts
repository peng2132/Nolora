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

export const customPresets: Record<string, { label: string; patch: Partial<ImageBedConfig['custom']> }> = {
  lsky: {
    label: '兰空 Lsky Pro',
    patch: {
      endpoint: 'https://your-lsky-domain.com/api/v1/upload',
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
    patch: {
      endpoint: 'https://your-site.com/api/1/upload',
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
    label: '自建 HTTP / Worker',
    patch: {
      endpoint: 'https://upload.your-domain.com/upload',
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

export function loadImageBedConfig(): ImageBedConfig {
  const base = defaultImageBedConfig();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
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

export function saveImageBedConfig(config: ImageBedConfig) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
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

function inferExtension(blob: Blob, originalName?: string): { ext: string; mime: string } {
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
): { filename: string; mime: string } {
  const { ext, mime } = inferExtension(blob, originalName);
  const rand = randomHex(2);
  const cleanOriginal = sanitizeStem(originalName || '');
  if (!config.timestampRename) {
    const stem = cleanOriginal || `img-${expandTokens('{timestamp}', now, rand, '')}-${rand}`;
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
  const expanded = expandTokens(prefix, now, '', '')
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return expanded;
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
  body: Uint8Array,
): Promise<HttpUploadResponse> {
  if (isTauri()) {
    return invoke<HttpUploadResponse>('http_upload', {
      method,
      url,
      headers,
      bodyBase64: bytesToBase64(body),
    });
  }
  const initHeaders: Record<string, string> = {};
  for (const [key, value] of headers) {
    if (key.toLowerCase() === 'host') continue;
    initHeaders[key] = value;
  }
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  const response = await fetch(url, { method, headers: initHeaders, body: copy.buffer });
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
      bytesBase64: bytesToBase64(bytes),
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

function encodeS3Path(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join('/');
}

async function uploadPicGo(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
  mime: string,
): Promise<string> {
  const endpoint = config.picgo.endpoint.trim();
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new Error('请填写有效的 PicGo Server 地址（如 http://127.0.0.1:36677/upload）');
  }
  const response = await defaultSendPicGoTemp(endpoint, filename, mime, bytes);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`PicGo 返回错误状态 ${response.status}：${response.body.slice(0, 160)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    const trimmed = response.body.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    throw new Error('PicGo 响应不是有效的 JSON 或图片地址');
  }
  if (parsed && typeof parsed === 'object' && 'success' in parsed && !(parsed as { success: unknown }).success) {
    const msg = (parsed as { message?: string }).message || '请检查 PicGo 当前图床设置';
    throw new Error(`PicGo 上传失败：${msg}`);
  }
  const url = autoExtractUrl(parsed);
  if (!url) throw new Error('未能从 PicGo 响应中提取图片 URL');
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
    throw new Error('请完整填写 S3 Endpoint、Bucket、AccessKey ID 与 SecretAccessKey');
  }
  const rawEndpoint = endpoint.trim().replace(/\/+$/, '');
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(/^https?:\/\//i.test(rawEndpoint) ? rawEndpoint : `https://${rawEndpoint}`);
  } catch {
    throw new Error('S3 Endpoint 格式无效');
  }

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
    canonicalUri = `${basePath}/${encodeURIComponent(cleanBucket)}/${encodedKey}`;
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
    throw new Error(`S3 上传失败（HTTP ${response.status}）：${response.body.slice(0, 180)}`);
  }

  const domain = customDomain.trim().replace(/\/+$/, '');
  if (domain) {
    const cleanDomain = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
    return `${cleanDomain}/${encodedKey}`;
  }
  return targetUrl;
}

async function uploadGithub(
  config: ImageBedConfig,
  bytes: Uint8Array,
  filename: string,
): Promise<string> {
  const repo = config.github.repo.trim().replace(/^\/+|\/+$/g, '');
  const branch = config.github.branch.trim() || 'main';
  const token = config.github.token.trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('请填写正确的 GitHub 仓库名（格式如 owner/repo）');
  }
  if (!token) {
    throw new Error('请填写 GitHub Personal Access Token');
  }
  const prefix = expandPathPrefix(config.github.pathPrefix);
  const rawKey = prefix ? `${prefix}/${filename}` : filename;
  const encodedKey = encodeS3Path(rawKey);
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodedKey}`;

  const bodyBytes = new TextEncoder().encode(JSON.stringify({
    message: `Upload ${filename} via Nolora`,
    content: bytesToBase64(bytes),
    branch,
  }));

  const response = await defaultSendHttp(
    'PUT',
    apiUrl,
    [
      ['Authorization', `Bearer ${token}`],
      ['Accept', 'application/vnd.github+json'],
      ['Content-Type', 'application/json'],
      ['User-Agent', 'Nolora'],
    ],
    bodyBytes,
  );
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GitHub 上传失败（HTTP ${response.status}）：${response.body.slice(0, 180)}`);
  }

  const domain = config.github.customDomain.trim().replace(/\/+$/, '');
  if (domain) {
    const cleanDomain = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
    return `${cleanDomain}/${encodedKey}`;
  }
  try {
    const parsed = JSON.parse(response.body) as { content?: { download_url?: string } };
    if (parsed.content?.download_url) return parsed.content.download_url;
  } catch {
    // Fallback to standard raw.githubusercontent.com path
  }
  return `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodedKey}`;
}

function parseJsonObject(text: string, label: string): Record<string, string> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${label} 不是合法的 JSON 格式`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 必须是 JSON 对象（如 {"key": "value"}）`);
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
  const rawUrl = endpoint.trim();
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new Error('请填写有效的自定义图床接口 URL（需以 http:// 或 https:// 开头）');
  }
  const resolvedUrl = rawUrl
    .replaceAll('{filename}', encodeURIComponent(filename))
    .replaceAll('{name}', encodeURIComponent(filename));

  const customHeaders = parseJsonObject(headersJson, '自定义请求头');
  const extraFields = parseJsonObject(extraFieldsJson, '附加字段');
  const headerEntries: Array<[string, string]> = Object.entries(customHeaders);
  let body: Uint8Array;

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
      [fileField.trim() || 'file']: bytesToBase64(bytes),
      filename,
      mime,
    };
    body = new TextEncoder().encode(JSON.stringify(payload));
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
    throw new Error(`图床上传失败（HTTP ${response.status}）：${response.body.slice(0, 180)}`);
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
      throw new Error('上传成功但未能提取图片 URL，请检查「响应 URL 路径」配置');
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
  config: ImageBedConfig,
  blob: Blob,
  originalName?: string,
): Promise<ImageUploadResult> {
  if (config.provider === 'local') {
    throw new Error('当前使用本地笔记库存储，请先选择图床服务');
  }
  const { filename, mime } = buildImageFileName(config, blob, originalName);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let url: string;
  switch (config.provider) {
    case 'picgo':
      url = await uploadPicGo(config, bytes, filename, mime);
      break;
    case 's3':
      url = await uploadS3(config, bytes, filename, mime);
      break;
    case 'github':
      url = await uploadGithub(config, bytes, filename);
      break;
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
    const message = error instanceof Error ? error.message : String(error);
    if (!config.fallbackToLocal) throw error;
    const url = await saveLocal(blob, filename);
    return { url, filename, remote: false, fallbackError: message };
  }
}
