import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mammoth from 'mammoth';
import { WebSocketServer, type WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Server-only session signing secret with ephemeral runtime fallback
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 12 * 1024 * 1024; // 12 MB per uploaded file
const MAX_EXTRACTED_CHARS = 100_000;

// Shared server-side Gemini client (Interactions v1/default)
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Dedicated module-scope v1beta clients for Audio (transcribe/TTS) and Live API
const audioAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    })
  : null;

const liveAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    })
  : null;

function getAudioClient(): GoogleGenAI | null {
  if (audioAi) return audioAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getLiveClient(): GoogleGenAI | null {
  if (liveAi) return liveAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// ---------------------------------------------------------------------------
// Data types (pure erasable TypeScript for tsx & Node native TS compatibility)
// ---------------------------------------------------------------------------

interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordSalt: string | null;
  passwordHash: string | null;
  googleSub?: string;
  photoURL?: string;
  provider: 'password' | 'google';
  createdAt: string;
}

interface PublicUser {
  id: string;
  name: string;
  email: string;
  photoURL?: string;
  provider: 'password' | 'google';
  createdAt: string;
}

interface SessionPayload {
  uid: string;
  sid: string;
  exp: number;
}

interface AttachmentPayload {
  id?: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'pdf' | 'docx' | 'txt';
  size?: number;
  data?: string;
  extractedText?: string;
}

interface ChatMessagePayload {
  role: 'user' | 'assistant';
  content: string;
  attachments?: AttachmentPayload[];
}

interface StoredChatSession {
  id: string;
  title: string;
  mode: 'chat' | 'writing' | 'coding';
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    attachments?: Array<{
      id: string;
      name: string;
      mimeType: string;
      kind: 'image' | 'pdf' | 'docx' | 'txt';
      size: number;
      extractedText?: string;
      persistedSummaryOnly?: boolean;
    }>;
    createdAt: number;
    error?: boolean;
  }>;
  createdAt: number;
  updatedAt: number;
}

interface LibraryRecord {
  id: string;
  ownerId: string;
  name: string;
  kind: 'image' | 'pdf' | 'docx' | 'txt';
  source: 'generated' | 'uploaded';
  mimeType: string;
  size: number;
  ext: string;
  createdAt: number;
  prompt?: string;
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style?: string;
  sourceMode?: 'text-to-image' | 'image-to-image';
  extractedText?: string;
}

// Persistent disk storage root (gitignored via data/)
const DATA_DIR = path.resolve(__dirname, 'data');
const DATA_FILES_DIR = path.resolve(DATA_DIR, 'files');
const USERS_STORE_PATH = path.resolve(DATA_DIR, 'users.json');
const CHATS_STORE_PATH = path.resolve(DATA_DIR, 'chats.json');
const LIBRARY_STORE_PATH = path.resolve(DATA_DIR, 'library.json');
const SAFE_ID_RE = /^[a-f0-9-]{8,64}$/i;

function ensureDataDirs(): void {
  fs.mkdirSync(DATA_FILES_DIR, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDataDirs();
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getSafeUserFilePath(ownerId: string, fileId: string, ext: string): string | null {
  if (!SAFE_ID_RE.test(ownerId) || !SAFE_ID_RE.test(fileId)) return null;
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin';
  const userDir = path.resolve(DATA_FILES_DIR, ownerId);
  const fullPath = path.resolve(userDir, `${fileId}.${safeExt}`);
  if (!fullPath.startsWith(userDir + path.sep) || !userDir.startsWith(DATA_FILES_DIR + path.sep)) {
    return null;
  }
  return fullPath;
}

function extForMime(mimeType: string, fallbackName: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return 'docx';
    case 'text/plain':
      return 'txt';
    default: {
      const ext = path.extname(fallbackName).replace('.', '').toLowerCase();
      return ext || 'bin';
    }
  }
}

function toPublicLibraryItem(record: LibraryRecord) {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    source: record.source,
    mimeType: record.mimeType,
    size: record.size,
    createdAt: record.createdAt,
    ...(record.prompt ? { prompt: record.prompt } : {}),
    ...(record.aspectRatio ? { aspectRatio: record.aspectRatio } : {}),
    ...(record.style ? { style: record.style } : {}),
    ...(record.sourceMode ? { sourceMode: record.sourceMode } : {}),
    ...(record.extractedText !== undefined ? { extractedText: record.extractedText } : {}),
    storage: 'server' as const,
  };
}

// Persistent account, session revocation, chat, and library stores
ensureDataDirs();
const usersByEmail = new Map<string, UserRecord>();
const usersById = new Map<string, UserRecord>();
const revokedSessionIds = new Set<string>();
const chatsByUserId = new Map<string, StoredChatSession[]>();
const libraryById = new Map<string, LibraryRecord>();

// Hydrate from disk on startup
for (const u of readJsonSafe<UserRecord[]>(USERS_STORE_PATH, [])) {
  if (u?.id && u?.email) {
    usersByEmail.set(u.email.toLowerCase(), u);
    usersById.set(u.id, u);
  }
}
for (const [uid, sessions] of Object.entries(
  readJsonSafe<Record<string, StoredChatSession[]>>(CHATS_STORE_PATH, {})
)) {
  if (Array.isArray(sessions)) chatsByUserId.set(uid, sessions);
}
for (const item of readJsonSafe<LibraryRecord[]>(LIBRARY_STORE_PATH, [])) {
  if (item?.id && item?.ownerId) libraryById.set(item.id, item);
}

function persistUsers(): void {
  writeJsonAtomic(USERS_STORE_PATH, Array.from(usersById.values()));
}

function persistChats(): void {
  const obj: Record<string, StoredChatSession[]> = {};
  for (const [uid, sessions] of chatsByUserId.entries()) {
    obj[uid] = sessions;
  }
  writeJsonAtomic(CHATS_STORE_PATH, obj);
}

function persistLibraryIndex(): void {
  writeJsonAtomic(LIBRARY_STORE_PATH, Array.from(libraryById.values()));
}

// Lightweight sliding-window auth attempt limiter (per IP)
const authAttempts = new Map<string, { count: number; resetAt: number }>();

// Per-model rate-limit / daily-quota cooldown cache (avoids repeating 429 requests)
interface ModelCooldownState {
  until: number;
  dailyExhausted: boolean;
  retryHint?: string;
}
const modelCooldowns = new Map<string, ModelCooldownState>();

function parseRetryInfo(raw: string): {
  isRateLimit: boolean;
  isDailyExhausted: boolean;
  isZeroLimitPaidOnly: boolean;
  waitMs: number;
  retryHint?: string;
} {
  const lower = raw.toLowerCase();
  const isRateLimit =
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota');
  if (!isRateLimit) {
    return { isRateLimit: false, isDailyExhausted: false, isZeroLimitPaidOnly: false, waitMs: 0 };
  }

  const isZeroLimitPaidOnly = /limit:\s*0\b/i.test(raw);
  const isDailyExhausted =
    !isZeroLimitPaidOnly &&
    (lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('rpd') ||
      lower.includes('requests per day'));

  // Parse phrases like "Please retry in 1h14m44s", "52m39s", or "45s"
  let parsedMs = 0;
  const retryMatch = raw.match(/retry in\s+((?:\d+h)?\s*(?:\d+m)?\s*(?:\d+(?:\.\d+)?s)?)/i);
  if (retryMatch?.[1]) {
    const token = retryMatch[1].trim();
    const h = Number(token.match(/(\d+)h/i)?.[1] ?? 0);
    const m = Number(token.match(/(\d+)m/i)?.[1] ?? 0);
    const s = Number(token.match(/(\d+(?:\.\d+)?)s/i)?.[1] ?? 0);
    parsedMs = Math.round(((h * 3600 + m * 60 + s) || 0) * 1000);
  }

  const waitMs =
    parsedMs > 0
      ? Math.min(parsedMs, 24 * 60 * 60_000)
      : isDailyExhausted
        ? 60 * 60_000 // Safe 1h cooldown if daily limit error omits exact reset duration
        : 60_000; // Short 60s cooldown for per-minute throttling

  return {
    isRateLimit: true,
    isDailyExhausted,
    isZeroLimitPaidOnly,
    waitMs,
    retryHint: retryMatch?.[1]?.trim() || undefined,
  };
}

function formatWaitTime(waitMs: number, preferSinhala: boolean): string {
  const totalMinutes = Math.max(1, Math.ceil(waitMs / 60_000));
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (preferSinhala) {
      return mins > 0 ? `පැය ${hours} විනාඩි ${mins} කින් පමණ` : `පැය ${hours} කින් පමණ`;
    }
    return mins > 0 ? `about ${hours}h ${mins}m` : `about ${hours} hour${hours > 1 ? 's' : ''}`;
  }
  return preferSinhala
    ? `විනාඩි ${totalMinutes} කින් පමණ`
    : `about ${totalMinutes} minute${totalMinutes > 1 ? 's' : ''}`;
}

function recordModelRateLimit(model: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  const info = parseRetryInfo(raw);
  if (!info.isRateLimit) return;
  modelCooldowns.set(model, {
    until: Date.now() + info.waitMs,
    dailyExhausted: info.isDailyExhausted,
    retryHint: info.retryHint,
  });
}

function buildQuotaMessage(
  isDailyExhausted: boolean,
  waitMs: number,
  preferSinhala: boolean
): string {
  const waitLabel = formatWaitTime(waitMs, preferSinhala);
  if (isDailyExhausted) {
    return preferSinhala
      ? `අද දින නොමිලේ AI ඉල්ලීම් සීමාව දැනට අවසන් වී ඇත. කරුණාකර ${waitLabel} නැවත උත්සාහ කරන්න. නොමිලේ භාවිත සීමාවන් දෛනිකව නැවත ආරම්භ වේ.`
      : `Today's free-tier AI request limit has been reached. Please try again in ${waitLabel}. Free-tier limits reset automatically on a daily schedule (or you can connect a billing-enabled key in Settings > Secrets for higher limits).`;
  }
  return preferSinhala
    ? `දැනට ඉල්ලීම් ප්‍රමාණය වැඩි නිසා තාවකාලික සීමාවකට ළඟා වී ඇත. කරුණාකර ${waitLabel} නැවත උත්සාහ කරන්න.`
    : `Too many requests were sent in a short time. Please pause briefly and try again in ${waitLabel}.`;
}

function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    authAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count += 1;
  return true;
}

// ---------------------------------------------------------------------------
// Password hashing & HMAC Bearer token helpers
// ---------------------------------------------------------------------------

function hashPassword(password: string, saltHex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, saltHex, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString('hex'));
    });
  });
}

async function verifyPassword(password: string, saltHex: string, expectedHashHex: string): Promise<boolean> {
  const actualHex = await hashPassword(password, saltHex);
  const actual = Buffer.from(actualHex, 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (
      typeof parsed.uid !== 'string' ||
      typeof parsed.sid !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now()) return null;
    if (revokedSessionIds.has(parsed.sid)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    ...(user.photoURL ? { photoURL: user.photoURL } : {}),
    provider: user.provider,
    createdAt: user.createdAt,
  };
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authSessionId?: string;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session is invalid or expired.' });
    return;
  }
  const user = usersById.get(payload.uid);
  if (!user) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  req.authUser = user;
  req.authSessionId = payload.sid;
  next();
}

// ---------------------------------------------------------------------------
// Prompt / System Instruction Builder
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function buildSystemInstruction(opts: {
  mode: 'chat' | 'writing' | 'coding';
  responseLanguage: 'auto' | 'en' | 'si';
  writingTone?: string;
  writingFormat?: string;
  codingLanguage?: string;
  codingAction?: string;
}): string {
  const lines: string[] = [
    'You are Cylone.Ai, a refined, accurate, and thoughtful bilingual AI assistant fluent in both English and Sinhala (සිංහල).',
    'Format responses cleanly with Markdown when helpful. Never fabricate citations, API keys, or unverifiable facts.',
  ];

  if (opts.responseLanguage === 'si') {
    lines.push(
      'Always respond in natural, grammatically accurate Sinhala (සිංහල Unicode script). Keep code identifiers, programming keywords, and technical syntax in standard English inside fenced code blocks.'
    );
  } else if (opts.responseLanguage === 'en') {
    lines.push('Always respond in clear, natural English only.');
  } else {
    lines.push(
      "Detect the user's language and reply ONLY in that single language (do not append translations into the other language). If the user writes in Sinhala (සිංහල) or Singlish, reply in natural Sinhala only (keeping code blocks and technical identifiers in English). If the user writes in English, reply in English only."
    );
  }

  if (opts.mode === 'writing') {
    lines.push(
      'You are operating as the Cylone.Ai Writing Assistant. Focus on exceptional prose clarity, structure, rhythm, and editorial polish. Provide ready-to-use drafts without unnecessary preamble.'
    );
    if (opts.writingFormat && opts.writingFormat !== 'auto') {
      lines.push(`Target format: ${opts.writingFormat}.`);
    }
    if (opts.writingTone && opts.writingTone !== 'auto') {
      lines.push(`Target tone: ${opts.writingTone}.`);
    }
  } else if (opts.mode === 'coding') {
    lines.push(
      'You are operating as the Cylone.Ai Coding Assistant. Act like a careful senior software engineer: produce clean, well-typed, secure, production-ready code inside properly labeled Markdown fenced code blocks, explain key trade-offs briefly, and catch edge cases.'
    );
    if (opts.codingLanguage && opts.codingLanguage !== 'auto') {
      lines.push(`Preferred programming language / stack: ${opts.codingLanguage}.`);
    }
    if (opts.codingAction && opts.codingAction !== 'auto') {
      lines.push(`Primary engineering focus: ${opts.codingAction}.`);
    }
  }

  return lines.join('\n');
}

function mapGeminiError(
  err: unknown,
  preferSinhala = false
): { status: number; message: string; code?: string; retryAfterSeconds?: number } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      message: preferSinhala
        ? 'සේවාදායක API යතුර සත්‍යාපනය කළ නොහැකි විය. කරුණාකර Settings > Secrets පරීක්ෂා කරන්න.'
        : 'The server API key could not be verified or lacks permission for this model. Please check the key in Settings > Secrets.',
    };
  }

  const retryInfo = parseRetryInfo(raw);
  if (retryInfo.isRateLimit) {
    if (retryInfo.isZeroLimitPaidOnly) {
      return {
        status: 429,
        code: 'PAID_KEY_REQUIRED',
        message: preferSinhala
          ? 'මෙම AI රූප මාදිලිය නොමිලේ භාවිත සීමාවේ (Free Tier: limit 0) ලබා ගත නොහැක. සැබෑ රූප නිර්මාණය කිරීමට කරුණාකර Settings > Secrets හි billing සක්‍රිය කළ API යතුරක් එක් කරන්න.'
          : 'This AI image model has no Free Tier quota (limit: 0). To generate real images, please attach a billing-enabled Gemini API key in Settings > Secrets.',
      };
    }
    return {
      status: 429,
      code: retryInfo.isDailyExhausted ? 'DAILY_QUOTA_EXHAUSTED' : 'RATE_LIMITED',
      retryAfterSeconds: Math.max(1, Math.ceil(retryInfo.waitMs / 1000)),
      message: buildQuotaMessage(retryInfo.isDailyExhausted, retryInfo.waitMs, preferSinhala),
    };
  }

  if (lower.includes('timed out') || lower.includes('timeouterror') || lower.includes('aborted')) {
    return {
      status: 504,
      code: 'TIMEOUT',
      message: preferSinhala
        ? 'AI සේවාවෙන් පිළිතුරු ලැබීමට වැඩි වේලාවක් ගත විය. කරුණාකර නැවත උත්සාහ කරන්න.'
        : 'The AI service timed out before finishing the request. Please try again.',
    };
  }

  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: preferSinhala
        ? 'ඉල්ලුම් කළ AI මාදිලිය දැනට ලබා ගත නොහැක.'
        : 'The requested AI model is currently unavailable for this API key.',
    };
  }
  if (lower.includes('safety') || lower.includes('blocked')) {
    return {
      status: 400,
      code: 'CONTENT_FILTERED',
      message: preferSinhala
        ? 'ආරක්ෂක පෙරහන් හේතුවෙන් මෙම පණිවිඩය සැකසිය නොහැකි විය. කරුණාකර වෙනත් ආකාරයකින් අසන්න.'
        : 'This prompt could not be processed due to content safety filters. Please revise your prompt and try again.',
    };
  }

  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: raw.length > 260 ? `${raw.slice(0, 260)}...` : raw || 'Unable to reach the AI service.',
  };
}

function detectFileKind(
  fileName: string,
  mimeType: string,
  buffer: Buffer
): { kind: 'image' | 'pdf' | 'docx' | 'txt'; normalizedMime: string } | null {
  const ext = path.extname(fileName).toLowerCase();
  const mime = mimeType.toLowerCase().trim();

  // JPEG magic bytes: FF D8 FF
  if (
    (mime === 'image/jpeg' || mime === 'image/jpg' || ext === '.jpg' || ext === '.jpeg') &&
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { kind: 'image', normalizedMime: 'image/jpeg' };
  }

  // PNG magic bytes: 89 50 4E 47
  if (
    (mime === 'image/png' || ext === '.png') &&
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { kind: 'image', normalizedMime: 'image/png' };
  }

  // WEBP magic bytes: RIFF....WEBP
  if (
    (mime === 'image/webp' || ext === '.webp') &&
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'image', normalizedMime: 'image/webp' };
  }

  // PDF magic bytes: %PDF-
  if (
    (mime === 'application/pdf' || ext === '.pdf') &&
    buffer.length >= 5 &&
    buffer.subarray(0, 5).toString('ascii') === '%PDF-'
  ) {
    return { kind: 'pdf', normalizedMime: 'application/pdf' };
  }

  // DOCX ZIP magic bytes: PK\x03\x04
  if (
    (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      ext === '.docx') &&
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    return {
      kind: 'docx',
      normalizedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  // Plain text
  if (mime === 'text/plain' || ext === '.txt') {
    return { kind: 'txt', normalizedMime: 'text/plain' };
  }

  return null;
}

function validateAttachments(raw: unknown): AttachmentPayload[] {
  if (!Array.isArray(raw)) return [];
  const out: AttachmentPayload[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.slice(0, 160) : 'file';
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.slice(0, 120) : '';
    const kind =
      obj.kind === 'image' || obj.kind === 'pdf' || obj.kind === 'docx' || obj.kind === 'txt'
        ? obj.kind
        : null;
    if (!kind) continue;

    const data =
      typeof obj.data === 'string' && obj.data.length <= MAX_FILE_BYTES * 1.4
        ? obj.data
        : undefined;
    const extractedText =
      typeof obj.extractedText === 'string'
        ? obj.extractedText.slice(0, MAX_EXTRACTED_CHARS)
        : undefined;

    out.push({
      id: typeof obj.id === 'string' ? obj.id.slice(0, 100) : undefined,
      name,
      mimeType,
      kind,
      size: typeof obj.size === 'number' ? obj.size : undefined,
      data,
      extractedText,
    });
  }
  return out;
}

function validateHistory(raw: unknown): ChatMessagePayload[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: ChatMessagePayload[] = [];
  for (const item of raw.slice(-24)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (obj.role !== 'user' && obj.role !== 'assistant') continue;
    const content = typeof obj.content === 'string' ? obj.content.slice(0, 16_000) : '';
    const attachments = obj.role === 'user' ? validateAttachments(obj.attachments) : [];
    if (content.trim().length > 0 || attachments.length > 0) {
      cleaned.push({
        role: obj.role,
        content,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    }
  }
  return cleaned;
}

function validateSessions(raw: unknown): StoredChatSession[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredChatSession[] = [];
  for (const s of raw.slice(0, 60)) {
    if (!s || typeof s !== 'object') continue;
    const obj = s as Record<string, unknown>;
    if (typeof obj.id !== 'string' || typeof obj.title !== 'string') continue;
    const mode = obj.mode === 'writing' || obj.mode === 'coding' ? obj.mode : 'chat';
    const messagesRaw = Array.isArray(obj.messages) ? obj.messages : [];
    const messages = messagesRaw
      .slice(-120)
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) => ({
        id: typeof m.id === 'string' ? m.id.slice(0, 100) : crypto.randomUUID(),
        role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: typeof m.content === 'string' ? m.content.slice(0, 24_000) : '',
        createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
        ...(m.error === true ? { error: true } : {}),
      }));

    out.push({
      id: obj.id.slice(0, 100),
      title: obj.title.slice(0, 120),
      mode,
      messages,
      createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
    });
  }
  return out;
}

function stripMarkdownForSpeech(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>\-*+]+\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsSinhala(text: string): boolean {
  return /[\u0D80-\u0DFF]/.test(text);
}

// ---------------------------------------------------------------------------
// Express Application
// ---------------------------------------------------------------------------

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));

  // Basic security headers (no X-Frame-Options so AI Studio iframe works cleanly)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Health endpoint (booleans only, zero secrets)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // ---------------- Auth Routes ----------------

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkAuthRateLimit(ip)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a minute and try again.' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2 || name.length > 60) {
      res.status(400).json({ error: 'Please enter your name (2–60 characters).' });
      return;
    }
    if (!EMAIL_RE.test(emailRaw) || emailRaw.length > 160) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }
    if (usersByEmail.has(emailRaw)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    try {
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = await hashPassword(password, salt);
      const user: UserRecord = {
        id: crypto.randomUUID(),
        name,
        email: emailRaw,
        passwordSalt: salt,
        passwordHash,
        provider: 'password',
        createdAt: new Date().toISOString(),
      };
      usersByEmail.set(user.email, user);
      usersById.set(user.id, user);
      chatsByUserId.set(user.id, []);
      persistUsers();
      persistChats();

      const sid = crypto.randomUUID();
      const token = signToken({
        uid: user.id,
        sid,
        exp: Date.now() + SESSION_TTL_MS,
      });

      res.status(201).json({ token, user: toPublicUser(user) });
    } catch {
      res.status(500).json({ error: 'Unable to create account right now.' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkAuthRateLimit(ip)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a minute and try again.' });
      return;
    }

    const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!EMAIL_RE.test(emailRaw) || password.length === 0) {
      res.status(400).json({ error: 'Please enter a valid email and password.' });
      return;
    }

    const user = usersByEmail.get(emailRaw);
    if (!user || !user.passwordSalt || !user.passwordHash) {
      // Constant-ish delay to reduce user enumeration timing signal
      await hashPassword(password, '00000000000000000000000000000000');
      res.status(401).json({
        error:
          user && user.provider === 'google'
            ? 'This account uses Google Sign-In. Please click "Continue with Google".'
            : 'Invalid email or password.',
      });
      return;
    }

    const ok = await verifyPassword(password, user.passwordSalt, user.passwordHash);
    if (!ok) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const sid = crypto.randomUUID();
    const token = signToken({
      uid: user.id,
      sid,
      exp: Date.now() + SESSION_TTL_MS,
    });

    res.json({ token, user: toPublicUser(user) });
  });

  app.post('/api/auth/google', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkAuthRateLimit(ip)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a minute and try again.' });
      return;
    }

    const googleAccessToken = extractBearer(req);
    if (!googleAccessToken) {
      res.status(401).json({ error: 'Missing Google access token.' });
      return;
    }

    try {
      // Verify the access token directly against Google's userinfo endpoint (never trust client profile fields)
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: {
          Authorization: `Bearer ${googleAccessToken}`,
        },
      });

      if (!infoRes.ok) {
        res.status(401).json({ error: 'Google verification failed. Please try signing in again.' });
        return;
      }

      const profile = (await infoRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };

      const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
      const sub = typeof profile.sub === 'string' ? profile.sub.trim() : '';
      if (!sub || !EMAIL_RE.test(email) || profile.email_verified !== true) {
        res.status(401).json({ error: 'A verified Google email address is required.' });
        return;
      }

      const safeName =
        typeof profile.name === 'string' && profile.name.trim().length > 0
          ? profile.name.trim().slice(0, 60)
          : email.split('@')[0].slice(0, 60);

      let safePicture: string | undefined;
      if (typeof profile.picture === 'string' && profile.picture.startsWith('https://')) {
        safePicture = profile.picture.slice(0, 400);
      }

      let user = usersByEmail.get(email);
      if (user) {
        // Link verified Google account to existing profile without removing password credentials
        user.googleSub = sub;
        if (safePicture) user.photoURL = safePicture;
        if (!user.name && safeName) user.name = safeName;
      } else {
        user = {
          id: crypto.randomUUID(),
          name: safeName,
          email,
          passwordSalt: null,
          passwordHash: null,
          googleSub: sub,
          ...(safePicture ? { photoURL: safePicture } : {}),
          provider: 'google',
          createdAt: new Date().toISOString(),
        };
        usersByEmail.set(user.email, user);
        usersById.set(user.id, user);
        chatsByUserId.set(user.id, []);
      }
      persistUsers();
      persistChats();

      const sid = crypto.randomUUID();
      const token = signToken({
        uid: user.id,
        sid,
        exp: Date.now() + SESSION_TTL_MS,
      });

      res.json({ token, user: toPublicUser(user) });
    } catch {
      res.status(502).json({ error: 'Unable to verify Google sign-in right now.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.json({ user: toPublicUser(req.authUser) });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    if (req.authSessionId) {
      revokedSessionIds.add(req.authSessionId);
    }
    res.json({ ok: true });
  });

  // ---------------- Synced Chat History Routes ----------------

  app.get('/api/chats', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.json({ sessions: chatsByUserId.get(uid) ?? [] });
  });

  app.put('/api/chats', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const sessions = validateSessions(req.body?.sessions);
    chatsByUserId.set(uid, sessions);
    persistChats();
    res.json({ ok: true, count: sessions.length });
  });

  app.delete('/api/chats/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const targetId = String(req.params.id || '');
    const current = chatsByUserId.get(uid) ?? [];
    chatsByUserId.set(
      uid,
      current.filter((s) => s.id !== targetId)
    );
    persistChats();
    res.json({ ok: true });
  });

  // ---------------- Persistent User-Isolated Library Routes ----------------

  app.get('/api/library', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const category = typeof req.query.category === 'string' ? req.query.category : 'all';
    const kindFilter = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';

    let items = Array.from(libraryById.values()).filter((item) => item.ownerId === uid);

    if (category === 'generated_images') {
      items = items.filter((i) => i.kind === 'image' && i.source === 'generated');
    } else if (category === 'uploaded_images') {
      items = items.filter((i) => i.kind === 'image' && i.source === 'uploaded');
    } else if (category === 'documents') {
      items = items.filter((i) => i.kind === 'pdf' || i.kind === 'docx' || i.kind === 'txt');
    } else if (category === 'recent') {
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      items = items.filter((i) => i.createdAt >= weekAgo);
    }

    if (kindFilter === 'image' || kindFilter === 'pdf' || kindFilter === 'docx' || kindFilter === 'txt') {
      items = items.filter((i) => i.kind === kindFilter);
    }

    if (search) {
      items = items.filter(
        (i) =>
          i.name.toLowerCase().includes(search) ||
          (i.prompt ? i.prompt.toLowerCase().includes(search) : false)
      );
    }

    if (sort === 'oldest') {
      items.sort((a, b) => a.createdAt - b.createdAt);
    } else if (sort === 'name') {
      items.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sort === 'size') {
      items.sort((a, b) => b.size - a.size);
    } else {
      items.sort((a, b) => b.createdAt - a.createdAt);
    }

    res.json({ items: items.map(toPublicLibraryItem) });
  });

  app.post('/api/library', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    if (!uid || !SAFE_ID_RE.test(uid)) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const safeName = path.basename(rawName).slice(0, 140) || 'file';
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
    const rawData = typeof req.body?.data === 'string' ? req.body.data.trim() : '';
    const source: 'generated' | 'uploaded' =
      req.body?.source === 'generated' ? 'generated' : 'uploaded';

    if (!rawData) {
      res.status(400).json({ error: 'Missing file data.' });
      return;
    }

    const base64Clean = rawData.includes(',') ? rawData.slice(rawData.indexOf(',') + 1) : rawData;
    const buffer = Buffer.from(base64Clean, 'base64');

    if (buffer.length === 0) {
      res.status(400).json({ error: `"${safeName}" appears to be empty.` });
      return;
    }
    if (buffer.length > MAX_FILE_BYTES) {
      res.status(413).json({
        error: `"${safeName}" exceeds the 12 MB storage limit.`,
      });
      return;
    }

    const detected = detectFileKind(safeName, mimeType, buffer);
    if (!detected) {
      res.status(400).json({
        error: `"${safeName}" is not a supported or valid file. Supported formats: JPG, PNG, WEBP, PDF, TXT, and DOCX.`,
      });
      return;
    }

    try {
      let extractedText: string | undefined;
      if (typeof req.body?.extractedText === 'string' && (detected.kind === 'txt' || detected.kind === 'docx')) {
        extractedText = req.body.extractedText.slice(0, MAX_EXTRACTED_CHARS);
      } else if (detected.kind === 'txt') {
        extractedText = buffer.toString('utf8').replace(/\0/g, '').slice(0, MAX_EXTRACTED_CHARS);
      } else if (detected.kind === 'docx') {
        const result = await mammoth.extractRawText({ buffer });
        extractedText = (result.value || '').trim().slice(0, MAX_EXTRACTED_CHARS);
      }

      const id = crypto.randomUUID();
      const ext = extForMime(detected.normalizedMime, safeName);
      const targetPath = getSafeUserFilePath(uid, id, ext);
      if (!targetPath) {
        res.status(400).json({ error: 'Invalid storage path.' });
        return;
      }

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, buffer);

      const allowedRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'] as const;
      const ratioRaw = typeof req.body?.aspectRatio === 'string' ? req.body.aspectRatio : undefined;
      const aspectRatio =
        ratioRaw && allowedRatios.includes(ratioRaw as (typeof allowedRatios)[number])
          ? (ratioRaw as (typeof allowedRatios)[number])
          : undefined;

      const record: LibraryRecord = {
        id,
        ownerId: uid,
        name: safeName,
        kind: detected.kind,
        source,
        mimeType: detected.normalizedMime,
        size: buffer.length,
        ext,
        createdAt: Date.now(),
        ...(typeof req.body?.prompt === 'string' && req.body.prompt.trim()
          ? { prompt: req.body.prompt.trim().slice(0, 2000) }
          : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(typeof req.body?.style === 'string' && req.body.style.trim()
          ? { style: req.body.style.trim().slice(0, 120) }
          : {}),
        ...(req.body?.sourceMode === 'image-to-image' || req.body?.sourceMode === 'text-to-image'
          ? { sourceMode: req.body.sourceMode }
          : {}),
        ...(extractedText !== undefined ? { extractedText } : {}),
      };

      libraryById.set(record.id, record);
      persistLibraryIndex();

      res.status(201).json({ item: toPublicLibraryItem(record) });
    } catch (err) {
      console.error('Library save error:', err);
      res.status(500).json({ error: `Could not save "${safeName}" to your library.` });
    }
  });

  app.get('/api/library/:id/content', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    const id = String(req.params.id || '');
    if (!uid || !SAFE_ID_RE.test(id)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const record = libraryById.get(id);
    if (!record || record.ownerId !== uid) {
      // Return 404 for both missing and foreign-owned items to prevent enumeration
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const targetPath = getSafeUserFilePath(record.ownerId, record.id, record.ext);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'File data is unavailable.' });
      return;
    }

    const downloadName = record.name.replace(/["\r\n]/g, '_');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', record.mimeType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${downloadName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(targetPath);
  });

  app.delete('/api/library/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser?.id;
    const id = String(req.params.id || '');
    if (!uid || !SAFE_ID_RE.test(id)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const record = libraryById.get(id);
    if (!record || record.ownerId !== uid) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const targetPath = getSafeUserFilePath(record.ownerId, record.id, record.ext);
    if (targetPath && fs.existsSync(targetPath)) {
      try {
        fs.unlinkSync(targetPath);
      } catch {
        // ignore missing file cleanup error
      }
    }

    libraryById.delete(id);
    persistLibraryIndex();
    res.json({ ok: true });
  });

  // ---------------- Real AI Chat Streaming Route ----------------

  app.post('/api/ai/chat', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        code: 'AI_NOT_CONFIGURED',
        error:
          'The server GEMINI_API_KEY is not configured yet. Please add it in Settings > Secrets to connect Cylone.Ai to the live AI model.',
      });
      return;
    }

    const modeRaw = req.body?.mode;
    const mode: 'chat' | 'writing' | 'coding' =
      modeRaw === 'writing' || modeRaw === 'coding' ? modeRaw : 'chat';

    const langRaw = req.body?.responseLanguage;
    const responseLanguage: 'auto' | 'en' | 'si' =
      langRaw === 'en' || langRaw === 'si' ? langRaw : 'auto';

    const reasoningRaw = req.body?.reasoning;
    const thinkingLevel: 'low' | 'medium' | 'high' | undefined =
      reasoningRaw === 'low' || reasoningRaw === 'medium' || reasoningRaw === 'high'
        ? reasoningRaw
        : undefined;

    const writingTone = typeof req.body?.writingTone === 'string' ? req.body.writingTone.slice(0, 40) : undefined;
    const writingFormat = typeof req.body?.writingFormat === 'string' ? req.body.writingFormat.slice(0, 40) : undefined;
    const codingLanguage = typeof req.body?.codingLanguage === 'string' ? req.body.codingLanguage.slice(0, 40) : undefined;
    const codingAction = typeof req.body?.codingAction === 'string' ? req.body.codingAction.slice(0, 40) : undefined;

    const messages = validateHistory(req.body?.messages);
    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      res.status(400).json({ error: 'Please provide a valid user prompt.' });
      return;
    }

    const systemInstruction = buildSystemInstruction({
      mode,
      responseLanguage,
      writingTone,
      writingFormat,
      codingLanguage,
      codingAction,
    });

    // ---------------- File Processing & Document Extraction Route ----------------

    // Convert messages (including multimodal attachments) into Interactions API steps
    const buildUserContentBlocks = (m: ChatMessagePayload) => {
      const blocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'document'; mime_type: string; data: string }
      > = [];

      for (const att of m.attachments ?? []) {
        if (att.kind === 'image' && att.data) {
          blocks.push({
            type: 'image',
            mime_type: att.mimeType || 'image/jpeg',
            data: att.data,
          });
        } else if (att.kind === 'pdf' && att.data) {
          blocks.push({
            type: 'document',
            mime_type: 'application/pdf',
            data: att.data,
          });
        } else if ((att.kind === 'txt' || att.kind === 'docx') && att.extractedText) {
          blocks.push({
            type: 'text',
            text: `[Attached document: ${att.name}]\n${att.extractedText}\n[End of ${att.name}]`,
          });
        } else if (att.name) {
          blocks.push({
            type: 'text',
            text: `[Previously attached file: ${att.name}]`,
          });
        }
      }

      if (m.content.trim().length > 0) {
        blocks.push({ type: 'text', text: m.content });
      } else if (blocks.length > 0) {
        blocks.push({
          type: 'text',
          text: 'Please analyze and summarize the attached file(s).',
        });
      }
      return blocks;
    };

    const inputSteps = messages.map((m) =>
      m.role === 'user'
        ? { type: 'user_input' as const, content: buildUserContentBlocks(m) }
        : { type: 'model_output' as const, content: [{ type: 'text' as const, text: m.content }] }
    );

    // Only abort when the HTTP response socket actually closes before finishing.
    // Note: on Express POST routes, `req.on('close')` fires as soon as the JSON body is read!
    const requestAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    });

    // Establish SSE headers after initial validation passes
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    // Keep reverse proxies from timing out while the model thinks
    if (!res.writableEnded && !res.destroyed) {
      res.write(': connected\n\n');
    }
    const keepAlive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': ping\n\n');
      }
    }, 10_000);

    // Prefer gemini-3.5-flash-lite as primary across all chat modes because it is currently
    // available with a higher free-tier quota and faster response times than gemini-helium (20 RPD).
    const lastUserText = messages[messages.length - 1]?.content ?? '';
    const preferSinhala = responseLanguage === 'si' || (responseLanguage === 'auto' && containsSinhala(lastUserText));

    const candidateModels =
      thinkingLevel === 'high'
        ? (['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const)
        : (['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'] as const);

    const isRetryableModelError = (err: unknown): boolean => {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      return (
        msg.includes('429') ||
        msg.includes('rate limit') ||
        msg.includes('quota') ||
        msg.includes('resource_exhausted') ||
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('overloaded') ||
        msg.includes('404') ||
        msg.includes('not_found') ||
        msg.includes('timed out') ||
        msg.includes('timeouterror')
      );
    };

    try {
      const now = Date.now();
      const activeCandidates = candidateModels.filter((model) => {
        const state = modelCooldowns.get(model);
        return !state || state.until <= now;
      });

      // Short-circuit immediately (0 API calls) if every model is already known to be on cooldown
      if (activeCandidates.length === 0) {
        const states = candidateModels
          .map((m) => modelCooldowns.get(m))
          .filter((s): s is ModelCooldownState => Boolean(s));
        const soonest = states.reduce((min, s) => Math.min(min, s.until), states[0]?.until ?? now + 60_000);
        const allDaily = states.length > 0 && states.every((s) => s.dailyExhausted);
        const waitMs = Math.max(10_000, soonest - now);
        sendEvent({
          type: 'error',
          code: allDaily ? 'DAILY_QUOTA_EXHAUSTED' : 'RATE_LIMITED',
          retryAfterSeconds: Math.ceil(waitMs / 1000),
          error: buildQuotaMessage(allDaily, waitMs, preferSinhala),
        });
        return;
      }

      let emittedText = false;
      let lastError: unknown = null;

      for (const model of activeCandidates) {
        if (requestAbort.signal.aborted || res.writableEnded || res.destroyed) break;

        try {
          const stream = await ai.interactions.create(
            {
              model,
              input: inputSteps,
              system_instruction: systemInstruction,
              ...(thinkingLevel === 'high' && model !== 'gemini-3.5-flash-lite'
                ? { generation_config: { thinking_level: 'high' as const } }
                : thinkingLevel === 'medium' && model !== 'gemini-3.5-flash-lite'
                  ? { generation_config: { thinking_level: 'medium' as const } }
                  : {}),
              stream: true,
              store: false,
            },
            {
              maxRetries: 0,
              timeout: model === 'gemini-4-hydrogen' ? 35_000 : 28_000,
              signal: requestAbort.signal,
            }
          );

          for await (const event of stream) {
            if (requestAbort.signal.aborted || res.writableEnded || res.destroyed) break;
            if (
              event.event_type === 'step.delta' &&
              event.delta &&
              event.delta.type === 'text' &&
              event.delta.text
            ) {
              emittedText = true;
              sendEvent({ type: 'delta', text: event.delta.text });
            }
          }

          if (emittedText || requestAbort.signal.aborted) {
            lastError = null;
            break;
          }
        } catch (modelErr) {
          lastError = modelErr;
          if (requestAbort.signal.aborted) break;
          console.warn(
            `Cylone.Ai model "${model}" failed:`,
            modelErr instanceof Error ? modelErr.message.slice(0, 180) : modelErr
          );

          if (!emittedText && isRetryableModelError(modelErr)) {
            recordModelRateLimit(model, modelErr);
            continue;
          }
          throw modelErr;
        }
      }

      if (lastError && !emittedText && !requestAbort.signal.aborted) {
        throw lastError;
      }

      if (!emittedText && !requestAbort.signal.aborted) {
        sendEvent({
          type: 'error',
          code: 'EMPTY_RESPONSE',
          error: preferSinhala
            ? 'AI මාදිලියෙන් හිස් පිළිතුරක් ලැබුණි. කරුණාකර ඔබගේ පණිවිඩය වෙනත් ආකාරයකින් නැවත යවන්න.'
            : 'The AI model returned an empty response. Please try rephrasing your prompt.',
        });
      } else if (!requestAbort.signal.aborted) {
        sendEvent({ type: 'done' });
      }
    } catch (err) {
      if (!requestAbort.signal.aborted) {
        console.error('Cylone.Ai chat error:', err);
        const mapped = mapGeminiError(err, preferSinhala);
        sendEvent({
          type: 'error',
          code: mapped.code,
          ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}),
          error: mapped.message,
        });
      }
    } finally {
      clearInterval(keepAlive);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  // ---------------- Real File Processing Route (JPG/PNG/WEBP/PDF/TXT/DOCX) ----------------

  app.post('/api/files/process', async (req: Request, res: Response) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const safeName = path.basename(rawName).slice(0, 140) || 'attachment';
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
    const rawData = typeof req.body?.data === 'string' ? req.body.data.trim() : '';

    if (!rawData) {
      res.status(400).json({ error: 'Missing file data.' });
      return;
    }

    const base64Clean = rawData.includes(',') ? rawData.slice(rawData.indexOf(',') + 1) : rawData;
    const buffer = Buffer.from(base64Clean, 'base64');

    if (buffer.length === 0) {
      res.status(400).json({ error: `"${safeName}" appears to be empty.` });
      return;
    }
    if (buffer.length > MAX_FILE_BYTES) {
      res.status(413).json({
        error: `"${safeName}" exceeds the 12 MB limit. Please upload a smaller file.`,
      });
      return;
    }

    const detected = detectFileKind(safeName, mimeType, buffer);
    if (!detected) {
      res.status(400).json({
        error: `"${safeName}" is not a supported or valid file. Supported formats: JPG, PNG, WEBP, PDF, TXT, and DOCX.`,
      });
      return;
    }

    try {
      let extractedText: string | undefined;
      if (detected.kind === 'txt') {
        extractedText = buffer.toString('utf8').replace(/\0/g, '').slice(0, MAX_EXTRACTED_CHARS);
      } else if (detected.kind === 'docx') {
        const result = await mammoth.extractRawText({ buffer });
        extractedText = (result.value || '').trim().slice(0, MAX_EXTRACTED_CHARS);
      }

      res.json({
        id: crypto.randomUUID(),
        name: safeName,
        mimeType: detected.normalizedMime,
        kind: detected.kind,
        size: buffer.length,
        ...(detected.kind === 'image' || detected.kind === 'pdf' ? { data: base64Clean } : {}),
        ...(extractedText !== undefined ? { extractedText } : {}),
      });
    } catch (err) {
      console.error('File processing error:', err);
      res.status(400).json({
        error: `Could not read "${safeName}". Please ensure the file is not corrupted or password-protected.`,
      });
    }
  });

  // ---------------- Real AI Image Generation Route (Independently Configurable) ----------------

  // Dedicated image-provider cooldowns (completely isolated from chat API rate limits)
  let geminiImagePaidOnlyUntil = 0;
  let pollinationsFreeCooldownUntil = 0;

  const IMAGE_DIMENSIONS: Record<'1:1' | '16:9' | '9:16' | '4:3' | '3:4', { width: number; height: number }> = {
    '1:1': { width: 1024, height: 1024 },
    '16:9': { width: 1024, height: 576 },
    '9:16': { width: 576, height: 1024 },
    '4:3': { width: 1024, height: 768 },
    '3:4': { width: 768, height: 1024 },
  };

  const getImageProviderMode = (): 'auto' | 'gemini' | 'huggingface' | 'pollinations' => {
    const raw = (process.env.IMAGE_PROVIDER || 'auto').trim().toLowerCase();
    if (raw === 'gemini' || raw === 'huggingface' || raw === 'pollinations') return raw;
    return 'auto';
  };

  const getGeminiImageClient = (): GoogleGenAI | null => {
    const imgKey = (process.env.GEMINI_IMAGE_API_KEY || '').trim();
    if (imgKey) {
      return new GoogleGenAI({
        apiKey: imgKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
    }
    return getGeminiClient();
  };

  async function generateWithHuggingFace(
    finalPrompt: string,
    aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4'
  ): Promise<
    | { ok: true; imageUrl: string; mimeType: string; provider: string }
    | { ok: false; status: number; code: string; error: string; retryAfterSeconds?: number }
  > {
    const hfToken = (process.env.HF_TOKEN || '').trim();
    if (!hfToken) {
      return {
        ok: false,
        status: 503,
        code: 'IMAGE_HF_NOT_CONFIGURED',
        error: 'Hugging Face image provider requires HF_TOKEN to be configured on the server.',
      };
    }

    const rawModel = (process.env.IMAGE_HF_MODEL || 'black-forest-labs/FLUX.1-schnell').trim();
    const safeModel = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(rawModel)
      ? rawModel
      : 'black-forest-labs/FLUX.1-schnell';

    const { width, height } = IMAGE_DIMENSIONS[aspectRatio];
    const endpoint = `https://api-inference.huggingface.co/models/${safeModel}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60_000);

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': 'application/json',
          Accept: 'image/png,image/jpeg,image/webp,image/*',
        },
        body: JSON.stringify({
          inputs: finalPrompt.slice(0, 1000),
          parameters: { width, height },
        }),
      });

      if (!upstream.ok) {
        if (upstream.status === 429) {
          return {
            ok: false,
            status: 429,
            code: 'IMAGE_FREE_LIMIT',
            retryAfterSeconds: 30,
            error: 'Hugging Face image rate limit reached. Please wait about 30s and click Retry.',
          };
        }
        return {
          ok: false,
          status: upstream.status === 503 ? 503 : 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error:
            upstream.status === 503
              ? 'The Hugging Face image model is warming up. Please retry in a few seconds.'
              : `Hugging Face image provider returned an error (HTTP ${upstream.status}).`,
        };
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'Hugging Face did not return a valid image file.',
        };
      }

      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.length < 256 || buffer.length > MAX_FILE_BYTES) {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'Hugging Face returned invalid or oversized image data.',
        };
      }

      const detected = detectFileKind('generated.png', contentType.split(';')[0].trim(), buffer);
      if (!detected || detected.kind !== 'image') {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'Hugging Face returned unsupported or corrupted image data.',
        };
      }

      return {
        ok: true,
        imageUrl: `data:${detected.normalizedMime};base64,${buffer.toString('base64')}`,
        mimeType: detected.normalizedMime,
        provider: `huggingface:${safeModel}`,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          ok: false,
          status: 504,
          code: 'IMAGE_TIMEOUT',
          error: 'Image generation timed out waiting for Hugging Face. Please retry.',
        };
      }
      return {
        ok: false,
        status: 502,
        code: 'IMAGE_PROVIDER_ERROR',
        error: 'Could not reach the Hugging Face image provider. Please retry.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function generateWithPollinationsSana(
    finalPrompt: string,
    aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4'
  ): Promise<
    | { ok: true; imageUrl: string; mimeType: string; provider: string }
    | { ok: false; status: number; code: string; error: string; retryAfterSeconds?: number }
  > {
    const now = Date.now();
    if (pollinationsFreeCooldownUntil > now) {
      const waitSec = Math.max(1, Math.ceil((pollinationsFreeCooldownUntil - now) / 1000));
      return {
        ok: false,
        status: 429,
        code: 'IMAGE_FREE_LIMIT',
        retryAfterSeconds: waitSec,
        error: `Free image provider limit reached (1 image per 45 seconds per network). Please wait about ${waitSec}s and click Retry, or configure a billed image key on the server for higher limits.`,
      };
    }

    const { width, height } = IMAGE_DIMENSIONS[aspectRatio];
    const rawModel = (process.env.IMAGE_POLLINATIONS_MODEL || 'sana').trim();
    const safeModel = /^[a-zA-Z0-9._-]+$/.test(rawModel) ? rawModel : 'sana';
    const urlPrompt = encodeURIComponent(finalPrompt.slice(0, 500));
    const seed = crypto.randomInt(1, 2_147_483_647);
    const endpoint = `https://image.pollinations.ai/prompt/${urlPrompt}?model=${encodeURIComponent(safeModel)}&width=${width}&height=${height}&nologo=true&seed=${seed}`;
    const pollinationsKey = (process.env.POLLINATIONS_API_KEY || '').trim();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45_000);

    try {
      const upstream = await fetch(endpoint, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'image/jpeg,image/png,image/webp,image/*',
          'User-Agent': 'Cylone.Ai/1.0',
          ...(pollinationsKey ? { Authorization: `Bearer ${pollinationsKey}` } : {}),
        },
      });

      if (!upstream.ok) {
        const bodyText = await upstream.text().catch(() => '');
        const retryMatch = bodyText.match(/Retry after\s+(\d+)\s*s/i);
        if (upstream.status === 402 || upstream.status === 429) {
          const waitSec = retryMatch ? Math.min(300, Math.max(5, Number(retryMatch[1]))) : 45;
          pollinationsFreeCooldownUntil = Date.now() + waitSec * 1000;
          return {
            ok: false,
            status: 429,
            code: 'IMAGE_FREE_LIMIT',
            retryAfterSeconds: waitSec,
            error: `Free image provider limit reached (1 image per 45 seconds per network). Please wait about ${waitSec}s and click Retry, or configure a billed image key on the server for higher limits.`,
          };
        }
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: `The free image provider returned an error (HTTP ${upstream.status}). Please try again shortly.`,
        };
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'The image provider did not return a valid image file. Please try again.',
        };
      }

      const arrayBuf = await upstream.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length < 256 || buffer.length > MAX_FILE_BYTES) {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'The image provider returned invalid or oversized image data. Please try again.',
        };
      }

      const detected = detectFileKind('generated.jpg', contentType.split(';')[0].trim(), buffer);
      if (!detected || detected.kind !== 'image') {
        return {
          ok: false,
          status: 502,
          code: 'IMAGE_PROVIDER_ERROR',
          error: 'The image provider returned corrupted or unsupported image data. Please try again.',
        };
      }

      return {
        ok: true,
        imageUrl: `data:${detected.normalizedMime};base64,${buffer.toString('base64')}`,
        mimeType: detected.normalizedMime,
        provider: `pollinations-${safeModel}`,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          ok: false,
          status: 504,
          code: 'IMAGE_TIMEOUT',
          error: 'Image generation timed out while waiting for the free provider. Please try again.',
        };
      }
      return {
        ok: false,
        status: 502,
        code: 'IMAGE_PROVIDER_ERROR',
        error: 'Could not reach the free image generation provider. Please check your connection and retry.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  app.post('/api/ai/image', async (req: Request, res: Response) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (prompt.length < 3 || prompt.length > 2000) {
      res.status(400).json({
        code: 'IMAGE_INVALID_PROMPT',
        error: 'Please enter an image description between 3 and 2000 characters.',
      });
      return;
    }

    const allowedRatios = ['1:1', '16:9', '9:16', '4:3', '3:4'] as const;
    const ratioRaw = typeof req.body?.aspectRatio === 'string' ? req.body.aspectRatio : '1:1';
    const aspectRatio = allowedRatios.includes(ratioRaw as (typeof allowedRatios)[number])
      ? (ratioRaw as (typeof allowedRatios)[number])
      : '1:1';

    const style = typeof req.body?.style === 'string' ? req.body.style.trim().slice(0, 120) : '';
    const finalPrompt = style && style !== 'none' ? `${prompt}. Visual style: ${style}.` : prompt;

    // Optional reference image for image-to-image generation
    let refBlock: { type: 'image'; data: string; mime_type: string } | null = null;
    if (req.body?.referenceImage && typeof req.body.referenceImage === 'object') {
      const refRawData =
        typeof req.body.referenceImage.data === 'string' ? req.body.referenceImage.data.trim() : '';
      const refMime =
        typeof req.body.referenceImage.mimeType === 'string'
          ? req.body.referenceImage.mimeType.trim()
          : '';
      const refName =
        typeof req.body.referenceImage.name === 'string'
          ? req.body.referenceImage.name
          : 'reference.png';

      if (refRawData) {
        const cleanRef = refRawData.includes(',')
          ? refRawData.slice(refRawData.indexOf(',') + 1)
          : refRawData;
        const buf = Buffer.from(cleanRef, 'base64');
        if (buf.length > 10 * 1024 * 1024) {
          res.status(413).json({
            code: 'IMAGE_REFERENCE_TOO_LARGE',
            error: 'Reference image must be 10 MB or smaller.',
          });
          return;
        }
        const detectedRef = detectFileKind(refName, refMime, buf);
        if (!detectedRef || detectedRef.kind !== 'image') {
          res.status(400).json({
            code: 'IMAGE_INVALID_REFERENCE',
            error: 'Reference photo must be a valid JPG, PNG, or WEBP image.',
          });
          return;
        }
        refBlock = {
          type: 'image',
          data: cleanRef,
          mime_type: detectedRef.normalizedMime,
        };
      }
    }

    const providerMode = getImageProviderMode();
    const geminiImgClient = getGeminiImageClient();
    const geminiImgModel = (process.env.IMAGE_GEMINI_MODEL || 'gemini-3.1-flash-lite-image').trim();
    const tryGemini =
      (providerMode === 'gemini' || providerMode === 'auto') &&
      Boolean(geminiImgClient) &&
      (providerMode === 'gemini' || Date.now() >= geminiImagePaidOnlyUntil);

    if (tryGemini && geminiImgClient) {
      try {
        const interaction = await geminiImgClient.interactions.create(
          {
            model: geminiImgModel,
            input: refBlock
              ? [refBlock, { type: 'text', text: finalPrompt }]
              : finalPrompt,
            response_format: {
              type: 'image',
              aspect_ratio: aspectRatio,
            },
            store: false,
          },
          { maxRetries: 0, timeout: 45_000 }
        );

        const img = interaction.output_image;
        if (img?.data) {
          const mimeType = img.mime_type || 'image/png';
          res.json({
            imageUrl: `data:${mimeType};base64,${img.data}`,
            mimeType,
            aspectRatio,
            prompt,
            sourceMode: refBlock ? 'image-to-image' : 'text-to-image',
            provider: geminiImgModel,
          });
          return;
        }

        for (const step of interaction.steps ?? []) {
          if (step.type === 'model_output') {
            for (const block of step.content ?? []) {
              if (block.type === 'image' && block.data) {
                const mimeType = block.mime_type || 'image/png';
                res.json({
                  imageUrl: `data:${mimeType};base64,${block.data}`,
                  mimeType,
                  aspectRatio,
                  prompt,
                  sourceMode: refBlock ? 'image-to-image' : 'text-to-image',
                  provider: geminiImgModel,
                });
                return;
              }
            }
          }
        }

        res.status(502).json({
          code: 'IMAGE_NO_DATA',
          error: 'The image model did not return image data for this prompt. Please try another description.',
        });
        return;
      } catch (err) {
        const mapped = mapGeminiError(err);
        if (mapped.code === 'PAID_KEY_REQUIRED' && providerMode === 'auto') {
          geminiImagePaidOnlyUntil = Date.now() + 5 * 60_000;
        } else {
          res.status(mapped.status).json({
            code: `IMAGE_${mapped.code}`,
            error: mapped.message,
          });
          return;
        }
      }
    }

    if (providerMode === 'gemini') {
      res.status(503).json({
        code: 'IMAGE_GEMINI_NOT_CONFIGURED',
        error:
          'No billing-enabled Gemini image API key is configured. Set GEMINI_IMAGE_API_KEY or GEMINI_API_KEY in Settings > Secrets, or switch IMAGE_PROVIDER to "auto" or "pollinations".',
      });
      return;
    }

    // Image-to-Image editing requires a billing-enabled Gemini API key; never fake reference editing
    if (refBlock) {
      res.status(429).json({
        code: 'IMAGE_TO_IMAGE_PAID_KEY_REQUIRED',
        error:
          'Image-to-Image editing with a reference photo requires a billing-enabled Gemini API key in Settings > Secrets. Switch to Text to Image to generate images using the free Sana provider (1 image every 45 seconds).',
      });
      return;
    }

    // Optional Hugging Face Inference provider (if explicitly selected or HF_TOKEN is configured in auto mode)
    if (providerMode === 'huggingface' || (providerMode === 'auto' && (process.env.HF_TOKEN || '').trim())) {
      const hfResult = await generateWithHuggingFace(finalPrompt, aspectRatio);
      if (hfResult.ok) {
        res.json({
          imageUrl: hfResult.imageUrl,
          mimeType: hfResult.mimeType,
          aspectRatio,
          prompt,
          sourceMode: 'text-to-image',
          provider: hfResult.provider,
        });
        return;
      }
      if (providerMode === 'huggingface') {
        res.status(hfResult.status).json({
          code: hfResult.code,
          error: hfResult.error,
          ...(hfResult.retryAfterSeconds ? { retryAfterSeconds: hfResult.retryAfterSeconds } : {}),
        });
        return;
      }
    }

    // Real free-tier Text-to-Image provider (Pollinations.ai Sana — no API key required)
    const fallback = await generateWithPollinationsSana(finalPrompt, aspectRatio);
    if (fallback.ok) {
      res.json({
        imageUrl: fallback.imageUrl,
        mimeType: fallback.mimeType,
        aspectRatio,
        prompt,
        sourceMode: 'text-to-image',
        provider: fallback.provider,
      });
      return;
    }

    res.status(fallback.status).json({
      code: fallback.code,
      error: fallback.error,
      ...(fallback.retryAfterSeconds ? { retryAfterSeconds: fallback.retryAfterSeconds } : {}),
    });
  });

  // ---------------- Real Speech-to-Text Route (gemini-3.5-transcribe) ----------------

  app.post('/api/ai/transcribe', async (req: Request, res: Response) => {
    const client = getAudioClient();
    if (!client) {
      res.status(503).json({
        code: 'AI_NOT_CONFIGURED',
        error: 'The server GEMINI_API_KEY is not configured yet.',
      });
      return;
    }

    const rawAudio = typeof req.body?.audio === 'string' ? req.body.audio.trim() : '';
    const rawMime = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : 'audio/webm';
    const lang = typeof req.body?.language === 'string' ? req.body.language : 'auto';

    if (!rawAudio) {
      res.status(400).json({ error: 'No audio recording was received.' });
      return;
    }

    const base64Audio = rawAudio.includes(',') ? rawAudio.slice(rawAudio.indexOf(',') + 1) : rawAudio;
    const buffer = Buffer.from(base64Audio, 'base64');
    if (buffer.length === 0 || buffer.length > 15 * 1024 * 1024) {
      res.status(400).json({ error: 'Audio recording must be non-empty and under 15 MB.' });
      return;
    }

    // Normalize browser MediaRecorder MIME types (strip codec suffix like ";codecs=opus")
    const baseMime = rawMime.split(';')[0].trim().toLowerCase();
    const allowedAudioMimes = new Set([
      'audio/webm',
      'audio/mp4',
      'audio/mpeg',
      'audio/mp3',
      'audio/wav',
      'audio/ogg',
      'audio/x-wav',
      'audio/wave',
    ]);
    const mimeType = allowedAudioMimes.has(baseMime)
      ? baseMime === 'audio/mp3'
        ? 'audio/mpeg'
        : baseMime === 'audio/x-wav' || baseMime === 'audio/wave'
          ? 'audio/wav'
          : baseMime
      : 'audio/webm';

    const instruction =
      lang === 'si'
        ? 'Transcribe this spoken audio accurately in Sinhala (සිංහල Unicode script). Output only the transcribed text.'
        : lang === 'en'
          ? 'Transcribe this spoken audio accurately in English. Output only the transcribed text.'
          : 'Transcribe this spoken audio accurately in its original language (English or Sinhala සිංහල Unicode script). Output only the transcribed text.';

    try {
      let transcript = '';

      if (lang === 'si') {
        const ai = getGeminiClient();
        if (!ai) {
          res.status(503).json({
            code: 'AI_NOT_CONFIGURED',
            error: 'The server GEMINI_API_KEY is not configured yet.',
          });
          return;
        }
        const siModels = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;
        const activeSiModels = siModels.filter((m) => {
          const state = modelCooldowns.get(m);
          return !state || state.until <= Date.now();
        });
        if (activeSiModels.length === 0) {
          const soonest = Math.min(...siModels.map((m) => modelCooldowns.get(m)?.until ?? Date.now() + 60_000));
          const allDaily = siModels.every((m) => modelCooldowns.get(m)?.dailyExhausted);
          const waitMs = Math.max(10_000, soonest - Date.now());
          res.status(429).json({
            code: allDaily ? 'DAILY_QUOTA_EXHAUSTED' : 'RATE_LIMITED',
            retryAfterSeconds: Math.ceil(waitMs / 1000),
            error: buildQuotaMessage(allDaily, waitMs, true),
          });
          return;
        }
        let siErr: unknown = null;
        for (const siModel of activeSiModels) {
          try {
            const interaction = await ai.interactions.create(
              {
                model: siModel,
                input: [
                  {
                    type: 'user_input',
                    content: [
                      { type: 'audio', data: base64Audio, mime_type: mimeType },
                      { type: 'text', text: instruction },
                    ],
                  },
                ],
                store: false,
              },
              { maxRetries: 0, timeout: 30_000 }
            );
            transcript = (interaction.output_text || '').trim();
            if (transcript) {
              siErr = null;
              break;
            }
          } catch (e) {
            recordModelRateLimit(siModel, e);
            siErr = e;
          }
        }
        if (!transcript && siErr) throw siErr;
      } else {
        const interaction = await client.interactions.create(
          {
            model: 'gemini-3.5-transcribe',
            input: [
              {
                type: 'audio',
                data: base64Audio,
                mime_type: mimeType,
              },
              {
                type: 'text',
                text: instruction,
              },
            ],
            store: false,
          },
          { maxRetries: 0, timeout: 30_000 }
        );
        transcript = (interaction.output_text || '').trim();
      }

      if (!transcript) {
        res.status(422).json({
          error: 'Could not detect clear speech in the recording. Please try again.',
        });
        return;
      }

      res.json({ text: transcript });
    } catch (err) {
      console.error('Transcription error:', err);
      const mapped = mapGeminiError(err, lang === 'si');
      res.status(mapped.status).json({
        code: mapped.code,
        ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}),
        error: mapped.message,
      });
    }
  });

  // ---------------- Real Text-to-Speech Route (gemini-3.8-flash-lite-tts) ----------------

  app.post('/api/ai/tts', async (req: Request, res: Response) => {
    const client = getAudioClient();
    if (!client) {
      res.status(503).json({
        code: 'AI_NOT_CONFIGURED',
        error: 'The server GEMINI_API_KEY is not configured yet.',
      });
      return;
    }

    const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
    const cleaned = stripMarkdownForSpeech(rawText).slice(0, 4000);
    if (!cleaned) {
      res.status(400).json({ error: 'There is no readable text to speak.' });
      return;
    }

    const isSinhala = containsSinhala(cleaned);
    const languageCode = isSinhala ? 'si-LK' : 'en-US';

    try {
      const interaction = await client.interactions.create(
        {
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text: cleaned,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: 'Warm, clear, natural assistant voice',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [
              {
                language: languageCode,
                voice: 'Kore',
              },
            ],
          },
          store: false,
        },
        { maxRetries: 0, timeout: 30_000 }
      );

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({
          error: 'The speech model did not return audio data.',
        });
        return;
      }

      const wavBuffer = Buffer.from(audio.data, 'base64');
      res.setHeader('Content-Type', audio.mime_type || 'audio/wav');
      res.setHeader('Content-Length', String(wavBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(wavBuffer);
    } catch (err) {
      console.error('TTS error:', err);
      const mapped = mapGeminiError(err, isSinhala);
      res.status(mapped.status).json({
        code: mapped.code,
        ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}),
        error: mapped.message,
      });
    }
  });

  // Return 404 JSON for unknown /api routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // ---------------- HTTP Server + Vite Dev Middleware / Static Build ----------------

  const server = http.createServer(app);
  let viteDevServer: { close: () => Promise<void> } | null = null;
  const hmrPath = '/__vite_hmr';

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    let previewHost: string | undefined;
    if (process.env.APP_URL) {
      try {
        previewHost = new URL(process.env.APP_URL).hostname;
      } catch {
        previewHost = undefined;
      }
    }

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: previewHost ? [previewHost, 'localhost', '127.0.0.1'] : undefined,
        hmr: hmrDisabled ? false : undefined,
        ws: {
          server,
          path: hmrPath,
        },
      },
      appType: 'spa',
    });
    viteDevServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // ---------------- WebSocket Bridge for Live Voice (/ws/live) ----------------

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {
      // Prevent aborted upgrade handshakes from emitting uncaught socket errors
    });
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      const protoHeader = request.headers['sec-websocket-protocol'];
      const protocolList = Array.isArray(protoHeader)
        ? protoHeader.join(',')
        : String(protoHeader || '');

      const isViteHmrUpgrade =
        !IS_PROD &&
        url.pathname === hmrPath &&
        (protocolList.includes('vite-hmr') || protocolList.includes('vite-ping'));

      if (isViteHmrUpgrade) {
        return; // Handled directly by Vite's attached WebSocket server on this HTTP server
      }

      if (url.pathname !== '/ws/live') {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, request) => {
    const client = getLiveClient();
    if (!client) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          error: 'The server GEMINI_API_KEY is not configured yet.',
        })
      );
      clientWs.close();
      return;
    }

    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const langParam = url.searchParams.get('lang') || 'auto';
    const langInstruction =
      langParam === 'si'
        ? 'Speak naturally in Sinhala (සිංහල).'
        : langParam === 'en'
          ? 'Speak naturally in English.'
          : 'Detect whether the user speaks English or Sinhala (සිංහල) and respond in the same language.';

    let liveSession: Awaited<ReturnType<typeof client.live.connect>> | null = null;
    let isClosed = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!isClosed && clientWs.readyState === 1) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      liveSession = await client.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Zephyr' },
            },
          },
          systemInstruction: `You are Cylone.Ai, a warm, concise, futuristic bilingual voice assistant. Keep spoken replies conversational and brief unless asked for detail. ${langInstruction}`,
        },
        callbacks: {
          onopen: () => {
            safeSend({ type: 'ready' });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              safeSend({ type: 'userTranscript', text: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              safeSend({ type: 'assistantTranscript', text: content.outputTranscription.text });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSend({ type: 'audio', audio: part.inlineData.data });
              }
            }
            if (content?.interrupted) {
              safeSend({ type: 'interrupted' });
            }
            if (content?.turnComplete) {
              safeSend({ type: 'turnComplete' });
            }
          },
          onerror: (err: unknown) => {
            console.error('Live API session error:', err);
            const mapped = mapGeminiError(err);
            safeSend({ type: 'error', error: mapped.message });
          },
          onclose: () => {
            if (!isClosed) {
              safeSend({ type: 'closed' });
              clientWs.close();
            }
          },
        },
      });
    } catch (err) {
      console.error('Failed to connect Gemini Live:', err);
      const mapped = mapGeminiError(err);
      safeSend({ type: 'error', error: mapped.message });
      clientWs.close();
      return;
    }

    clientWs.on('message', (data) => {
      if (isClosed || !liveSession) return;
      try {
        const msg = JSON.parse(data.toString()) as {
          type?: string;
          audio?: string;
          text?: string;
        };
        if (msg.audio && typeof msg.audio === 'string') {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.text && typeof msg.text === 'string') {
          liveSession.sendRealtimeInput({ text: msg.text.slice(0, 2000) });
        }
      } catch {
        // ignore malformed packet
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore
      }
    });

    clientWs.on('error', () => {
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore
      }
    });
  });

  const shutdown = () => {
    wss.clients.forEach((client) => {
      try {
        client.close(1001, 'Server restarting');
      } catch {
        // ignore
      }
    });
    wss.close();
    const finish = () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    };
    if (viteDevServer) {
      viteDevServer.close().then(finish, finish);
    } else {
      finish();
    }
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cylone.Ai server listening on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start Cylone.Ai server:', err);
  process.exit(1);
});
