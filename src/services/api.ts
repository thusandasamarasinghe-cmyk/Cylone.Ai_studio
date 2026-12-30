import type {
  AuthUser,
  ChatAttachment,
  ChatMode,
  ChatSession,
  CodingOptions,
  LibraryCategory,
  LibraryItem,
  LibrarySortBy,
  LibrarySource,
  ReasoningDepth,
  ResponseLanguage,
  WritingOptions,
} from '../types/cylone';

// Bearer token is held strictly in JS memory (never written to localStorage/sessionStorage)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

function authHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

export interface StreamChatParams {
  mode: ChatMode;
  responseLanguage: ResponseLanguage;
  reasoning: ReasoningDepth;
  writing?: WritingOptions;
  coding?: CodingOptions;
  messages: Array<{
    role: 'user' | 'assistant';
    content: string;
    attachments?: ChatAttachment[];
  }>;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
}

export interface ApiErrorInfo {
  code?: string;
  message: string;
}

export async function streamChat(params: StreamChatParams): Promise<void> {
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: authHeaders(),
    signal: params.signal,
    body: JSON.stringify({
      mode: params.mode,
      responseLanguage: params.responseLanguage,
      reasoning: params.reasoning,
      writingTone: params.writing?.tone,
      writingFormat: params.writing?.format,
      codingLanguage: params.coding?.language,
      codingAction: params.coding?.action,
      messages: params.messages,
    }),
  });

  if (!response.ok) {
    let errMsg = `Request failed (${response.status})`;
    let code: string | undefined;
    try {
      const data = (await response.json()) as { error?: string; code?: string };
      if (data.error) errMsg = data.error;
      code = data.code;
    } catch {
      // ignore json parse failure
    }
    const err = new Error(errMsg) as Error & { code?: string };
    err.code = code;
    throw err;
  }

  if (!response.body) {
    throw new Error('Streaming response is unavailable in this browser.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedText = false;
  let timedOut = false;

  const firstTokenTimer = window.setTimeout(() => {
    if (!receivedText) {
      timedOut = true;
      void reader.cancel().catch(() => {});
    }
  }, 45_000);

  const processBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith(':')) return;
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;

    const jsonStr = dataLines.join('\n');
    try {
      const evt = JSON.parse(jsonStr) as {
        type?: string;
        text?: string;
        error?: string;
        code?: string;
      };
      if (evt.type === 'delta' && evt.text) {
        if (!receivedText) {
          window.clearTimeout(firstTokenTimer);
        }
        receivedText = true;
        params.onDelta(evt.text);
      } else if (evt.type === 'error') {
        window.clearTimeout(firstTokenTimer);
        const err = new Error(evt.error || 'The AI model returned an error.') as Error & {
          code?: string;
          retryAfterSeconds?: number;
        };
        err.code = evt.code;
        if (typeof (evt as { retryAfterSeconds?: unknown }).retryAfterSeconds === 'number') {
          err.retryAfterSeconds = (evt as { retryAfterSeconds?: number }).retryAfterSeconds;
        }
        throw err;
      }
    } catch (parseErr) {
      if (parseErr instanceof SyntaxError) return;
      throw parseErr;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        processBlock(block);
      }
    }

    // Flush remaining decoded text and any trailing SSE block without trailing newline
    buffer += decoder.decode();
    if (buffer.trim()) {
      processBlock(buffer);
    }
  } finally {
    window.clearTimeout(firstTokenTimer);
  }

  if (timedOut && !params.signal.aborted) {
    const err = new Error(
      'The AI took too long to respond. Please check your connection and try again.'
    ) as Error & { code?: string };
    err.code = 'TIMEOUT';
    throw err;
  }

  if (!receivedText && !params.signal.aborted) {
    const err = new Error(
      'No reply was received from the AI service. Please try sending your message again.'
    ) as Error & { code?: string };
    err.code = 'EMPTY_RESPONSE';
    throw err;
  }
}

export async function processAttachmentApi(
  file: File,
  onProgress?: (percent: number) => void
): Promise<ChatAttachment> {
  onProgress?.(15);
  const base64Data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress?.(Math.min(60, Math.round((ev.loaded / ev.total) * 60)));
      }
    };
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result);
    };
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}".`));
    reader.readAsDataURL(file);
  });

  onProgress?.(75);
  const response = await fetch('/api/files/process', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      name: file.name,
      mimeType: file.type,
      data: base64Data,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as ChatAttachment & { error?: string };
  if (!response.ok || !data.id) {
    throw new Error(data.error || `Failed to process "${file.name}".`);
  }

  onProgress?.(100);
  return {
    ...data,
    ...(data.kind === 'image' && data.data
      ? { previewUrl: `data:${data.mimeType};base64,${data.data}` }
      : {}),
  };
}

export async function generateImageApi(input: {
  prompt: string;
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style: string;
  referenceImage?: { name: string; mimeType: string; data: string };
}): Promise<{
  imageUrl: string;
  aspectRatio: string;
  prompt: string;
  sourceMode: 'text-to-image' | 'image-to-image';
}> {
  const response = await fetch('/api/ai/image', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(input),
  });

  const data = (await response.json().catch(() => ({}))) as {
    imageUrl?: string;
    aspectRatio?: string;
    prompt?: string;
    sourceMode?: 'text-to-image' | 'image-to-image';
    error?: string;
    code?: string;
    retryAfterSeconds?: number;
  };

  if (!response.ok || !data.imageUrl) {
    const err = new Error(data.error || `Image generation failed (${response.status}).`) as Error & {
      code?: string;
      retryAfterSeconds?: number;
    };
    err.code = data.code;
    err.retryAfterSeconds = data.retryAfterSeconds;
    throw err;
  }

  return {
    imageUrl: data.imageUrl,
    aspectRatio: data.aspectRatio || input.aspectRatio,
    prompt: data.prompt || input.prompt,
    sourceMode: data.sourceMode || (input.referenceImage ? 'image-to-image' : 'text-to-image'),
  };
}

export async function transcribeAudioApi(input: {
  audioBlob: Blob;
  language: ResponseLanguage;
}): Promise<string> {
  const base64Audio = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(input.audioBlob);
  });

  const response = await fetch('/api/ai/transcribe', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      audio: base64Audio,
      mimeType: input.audioBlob.type || 'audio/webm',
      language: input.language,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
  if (!response.ok || !data.text) {
    throw new Error(data.error || 'Could not transcribe audio.');
  }
  return data.text;
}

export async function synthesizeSpeechApi(input: {
  text: string;
  language?: ResponseLanguage;
}): Promise<Blob> {
  const response = await fetch('/api/ai/tts', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Speech generation failed (${response.status}).`);
  }
  return response.blob();
}

export async function registerUserApi(input: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  const response = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = (await response.json().catch(() => ({}))) as {
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!response.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Registration failed.');
  }
  setAuthToken(data.token);
  return { token: data.token, user: data.user };
}

export async function loginUserApi(input: {
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = (await response.json().catch(() => ({}))) as {
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!response.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Sign in failed.');
  }
  setAuthToken(data.token);
  return { token: data.token, user: data.user };
}

export async function loginWithGoogleApi(googleAccessToken: string): Promise<{
  token: string;
  user: AuthUser;
}> {
  const response = await fetch('/api/auth/google', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${googleAccessToken}`,
    },
  });
  const data = (await response.json().catch(() => ({}))) as {
    token?: string;
    user?: AuthUser;
    error?: string;
  };
  if (!response.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Google sign-in failed.');
  }
  setAuthToken(data.token);
  return { token: data.token, user: data.user };
}

export async function logoutUserApi(): Promise<void> {
  if (inMemoryToken) {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: authHeaders(),
    }).catch(() => {});
  }
  setAuthToken(null);
}

export async function fetchSyncedChatsApi(): Promise<ChatSession[] | null> {
  if (!inMemoryToken) return null;
  const response = await fetch('/api/chats', {
    method: 'GET',
    headers: authHeaders(),
  });
  if (!response.ok) return null;
  const data = (await response.json().catch(() => ({}))) as { sessions?: ChatSession[] };
  return Array.isArray(data.sessions) ? data.sessions : [];
}

export async function syncChatsApi(sessions: ChatSession[]): Promise<void> {
  if (!inMemoryToken) return;
  await fetch('/api/chats', {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ sessions }),
  }).catch(() => {});
}

// ---------------- Persistent Library API ----------------

export async function listLibraryApi(params?: {
  category?: LibraryCategory;
  kind?: string;
  search?: string;
  sort?: LibrarySortBy;
}): Promise<LibraryItem[]> {
  if (!inMemoryToken) return [];
  const qs = new URLSearchParams();
  if (params?.category) qs.set('category', params.category);
  if (params?.kind) qs.set('kind', params.kind);
  if (params?.search) qs.set('search', params.search);
  if (params?.sort) qs.set('sort', params.sort);

  const response = await fetch(`/api/library?${qs.toString()}`, {
    method: 'GET',
    headers: authHeaders(),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Could not load library files.');
  }
  const data = (await response.json()) as { items?: LibraryItem[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function saveToLibraryApi(input: {
  name: string;
  mimeType: string;
  data: string;
  source: LibrarySource;
  prompt?: string;
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style?: string;
  sourceMode?: 'text-to-image' | 'image-to-image';
  extractedText?: string;
}): Promise<LibraryItem> {
  const response = await fetch('/api/library', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(input),
  });
  const data = (await response.json().catch(() => ({}))) as { item?: LibraryItem; error?: string };
  if (!response.ok || !data.item) {
    throw new Error(data.error || `Failed to save "${input.name}" to library.`);
  }
  return data.item;
}

export async function fetchLibraryContentBlobApi(
  id: string,
  download = false
): Promise<Blob> {
  const url = `/api/library/${encodeURIComponent(id)}/content${download ? '?download=1' : ''}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: inMemoryToken ? { Authorization: `Bearer ${inMemoryToken}` } : {},
  });
  if (!response.ok) {
    throw new Error('Could not load file content.');
  }
  return response.blob();
}

export async function fetchLibraryAsAttachmentApi(item: LibraryItem): Promise<ChatAttachment> {
  const blob = await fetchLibraryContentBlobApi(item.id, false);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to read library file.'));
    reader.readAsDataURL(blob);
  });
  const rawBase64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
  return {
    id: crypto.randomUUID(),
    name: item.name,
    kind: item.kind,
    mimeType: item.mimeType,
    size: item.size,
    ...(item.kind === 'image' || item.kind === 'pdf' ? { data: rawBase64 } : {}),
    ...(item.kind === 'image' ? { previewUrl: dataUrl } : {}),
    ...(item.extractedText !== undefined ? { extractedText: item.extractedText } : {}),
  };
}

export async function deleteLibraryItemApi(id: string): Promise<void> {
  const response = await fetch(`/api/library/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Could not delete library file.');
  }
}

