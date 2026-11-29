export const IMPORT_ERRORS = {
  INVALID_URL: 'Please enter a valid video URL.',
  TIKTOK_UNSUPPORTED:
    'This TikTok link cannot be imported directly. Please save the video using an authorized method and upload the video file.',
  PRIVATE_OR_INACCESSIBLE: 'This video is private or inaccessible.',
  UNSUPPORTED_FORMAT: 'This video format is not supported.',
  DOWNLOAD_FAILED: 'Unable to retrieve video from this link.',
  FFPROBE_FAILED: 'Unable to read video metadata. Please upload an MP4, MOV, or WEBM file.',
  NETWORK_ERROR: 'Network error. Please retry.',
  FILE_TOO_LARGE: 'Remote video exceeds the 500 MB limit.',
  SSRF_BLOCKED: 'Private or local network URLs are not allowed.',
} as const;

export type ImportErrorCode =
  | 'invalid_url'
  | 'ssrf_blocked'
  | 'tiktok_unsupported'
  | 'private_video'
  | 'unsupported_format'
  | 'download_failed'
  | 'ffprobe_failed'
  | 'network_error'
  | 'file_too_large'
  | 'cancelled';

export type UrlSourceKind = 'direct_video' | 'tiktok' | 'public_url';

export interface ValidatedVideoUrl {
  valid: boolean;
  normalizedUrl?: string;
  sourceKind?: UrlSourceKind;
  error?: string;
  errorCode?: ImportErrorCode;
}

const DIRECT_VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i;

const TIKTOK_PAGE_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'us.tiktok.com',
  't.tiktok.com',
  'tiktokv.com',
  'www.tiktokv.com',
]);

function stripBrackets(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '');
}

function parseIpv4Parts(ip: string): number[] | null {
  const match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

export function isPrivateOrLoopbackIp(ipInput: string): boolean {
  const ip = stripBrackets(ipInput.trim()).split('%')[0];

  const ipv4 = parseIpv4Parts(ip);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 0) return true; // 0.0.0.0/8 ("this network")
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 0 && ipv4[2] === 0) return true; // 192.0.0.0/24 IETF
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6 checks
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // Unique local fc00::/7
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // Link-local fe80::/10
  }
  if (lower.startsWith('ff')) return true; // Multicast

  // IPv4-mapped IPv6 dotted form: ::ffff:127.0.0.1
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice('::ffff:'.length);
    if (parseIpv4Parts(tail)) {
      return isPrivateOrLoopbackIp(tail);
    }
    // Hex-encoded IPv4-mapped form e.g. ::ffff:7f00:0001
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrLoopbackIp(dotted);
    }
  }

  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = stripBrackets(hostname.trim());
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }

  // Block bare single-label internal hostnames (e.g. "redis", "db", "metadata") unless IPv4/IPv6
  if (!host.includes('.') && !host.includes(':')) {
    return true;
  }

  return isPrivateOrLoopbackIp(host);
}

export function isTikTokHostname(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (TIKTOK_PAGE_HOSTS.has(host)) return true;
  if (host.endsWith('.tiktok.com') || host.endsWith('.tiktokv.com')) {
    // Exclude direct CDN media hosts when they actually point to media files
    return !host.includes('tiktokcdn');
  }
  return false;
}

export function isTikTokWebpageUrl(urlObj: URL): boolean {
  const host = stripBrackets(urlObj.hostname);
  if (isTikTokHostname(host)) {
    return !DIRECT_VIDEO_EXT_RE.test(urlObj.pathname);
  }
  return false;
}

export function normalizeVideoUrlInput(rawUrl: string): string {
  let cleaned = rawUrl.trim();
  // Strip accidental surrounding quotes or angle brackets from copy/paste
  cleaned = cleaned.replace(/^[<"']+|[>"']+$/g, '').trim();
  if (!cleaned) return '';

  // Only auto-prepend https:// when no explicit scheme is present and input looks like a domain/path
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned);
  if (!hasScheme && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}([/:?#].*)?$/.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  return cleaned;
}

export function classifyAndValidateVideoUrl(rawUrl: string): ValidatedVideoUrl {
  const candidate = normalizeVideoUrlInput(rawUrl);
  if (!candidate || /\s/.test(candidate)) {
    return {
      valid: false,
      error: IMPORT_ERRORS.INVALID_URL,
      errorCode: 'invalid_url',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      error: IMPORT_ERRORS.INVALID_URL,
      errorCode: 'invalid_url',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: IMPORT_ERRORS.INVALID_URL,
      errorCode: 'invalid_url',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      error: IMPORT_ERRORS.INVALID_URL,
      errorCode: 'invalid_url',
    };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      valid: false,
      error: IMPORT_ERRORS.SSRF_BLOCKED,
      errorCode: 'ssrf_blocked',
    };
  }

  // Strip fragment identifier before server-side fetch
  parsed.hash = '';
  const normalizedUrl = parsed.toString();

  if (isTikTokWebpageUrl(parsed)) {
    return {
      valid: true,
      normalizedUrl,
      sourceKind: 'tiktok',
    };
  }

  if (DIRECT_VIDEO_EXT_RE.test(parsed.pathname)) {
    return {
      valid: true,
      normalizedUrl,
      sourceKind: 'direct_video',
    };
  }

  return {
    valid: true,
    normalizedUrl,
    sourceKind: 'public_url',
  };
}

export function isSupportedVideoContentType(contentTypeHeader: string | null | undefined): boolean {
  if (!contentTypeHeader) return true; // Rely on magic bytes if header absent
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  if (!mime) return true;

  if (
    mime === 'video/mp4' ||
    mime === 'video/quicktime' ||
    mime === 'video/webm' ||
    mime === 'video/x-m4v' ||
    mime === 'video/mpeg4' ||
    mime === 'application/octet-stream' ||
    mime === 'binary/octet-stream'
  ) {
    return true;
  }

  if (
    mime.startsWith('text/') ||
    mime.includes('html') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('javascript') ||
    mime.startsWith('image/') ||
    mime === 'application/pdf' ||
    mime === 'application/zip' ||
    mime === 'application/x-msdownload' ||
    mime === 'application/x-executable'
  ) {
    return false;
  }

  return mime.startsWith('video/');
}

export interface MagicByteCheckResult {
  valid: boolean;
  ext?: '.mp4' | '.mov' | '.webm';
  mime?: string;
  reason?: 'too_short' | 'html_or_text' | 'json_or_text' | 'executable' | 'unrecognized';
}

export function detectVideoContainerFromMagicBytes(bytes: Uint8Array): MagicByteCheckResult {
  if (bytes.length < 12) {
    return { valid: false, reason: 'too_short' };
  }

  // Reject executable signatures immediately (ELF, Windows PE/MZ, Mach-O, script shebang)
  if (
    (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) ||
    (bytes[0] === 0x4d && bytes[1] === 0x5a) ||
    (bytes[0] === 0x23 && bytes[1] === 0x21) ||
    (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && (bytes[3] === 0xce || bytes[3] === 0xcf)) ||
    (bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe)
  ) {
    return { valid: false, reason: 'executable' };
  }

  // Check for HTML / XML / SVG / JSON / plaintext masquerading as video
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 96)))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();

  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.startsWith('<body') ||
    headText.startsWith('<script') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<svg')
  ) {
    return { valid: false, reason: 'html_or_text' };
  }

  if (headText.startsWith('{') || headText.startsWith('[')) {
    return { valid: false, reason: 'json_or_text' };
  }

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { valid: true, ext: '.webm', mime: 'video/webm' };
  }

  // ISO Base Media File Format (MP4 / M4V / MOV): size (4 bytes) + box type (bytes 4..7)
  const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (boxType === 'ftyp') {
    const majorBrand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (majorBrand === 'qt  ') {
      return { valid: true, ext: '.mov', mime: 'video/quicktime' };
    }
    return { valid: true, ext: '.mp4', mime: 'video/mp4' };
  }

  // Legacy QuickTime MOV files can begin with moov/mdat/wide/free/skip/pnot atoms
  if (
    boxType === 'moov' ||
    boxType === 'mdat' ||
    boxType === 'wide' ||
    boxType === 'free' ||
    boxType === 'skip' ||
    boxType === 'pnot'
  ) {
    return { valid: true, ext: '.mov', mime: 'video/quicktime' };
  }

  return { valid: false, reason: 'unrecognized' };
}
