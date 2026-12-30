export type WorkspaceMode = 'chat' | 'writing' | 'coding' | 'image' | 'library';
export type ChatMode = 'chat' | 'writing' | 'coding';
export type UILanguage = 'en' | 'si';
export type ResponseLanguage = 'auto' | 'en' | 'si';
export type ReasoningDepth = 'low' | 'medium' | 'high';

export type AttachmentKind = 'image' | 'pdf' | 'docx' | 'txt';

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: AttachmentKind;
  size: number;
  /** Base64 raw payload (no data: prefix) — kept in memory / stripped from localStorage for large files */
  data?: string;
  /** Thumbnail or full data URL for inline preview of images */
  previewUrl?: string;
  /** Extracted plain text for TXT and DOCX documents */
  extractedText?: string;
  /** True if raw binary was pruned when saving to browser storage */
  persistedSummaryOnly?: boolean;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  photoURL?: string;
  provider?: 'password' | 'google';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
  createdAt: number;
  error?: boolean;
  errorCode?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  mode: ChatMode;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface GeneratedImageItem {
  id: string;
  prompt: string;
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style: string;
  imageUrl: string;
  sourceMode: 'text-to-image' | 'image-to-image';
  createdAt: number;
}

export interface WritingOptions {
  tone: string;
  format: string;
}

export interface CodingOptions {
  language: string;
  action: string;
}

export type LibraryCategory =
  | 'all'
  | 'generated_images'
  | 'uploaded_images'
  | 'documents'
  | 'recent';

export type LibrarySource = 'generated' | 'uploaded';
export type LibrarySortBy = 'newest' | 'oldest' | 'name' | 'size';

export interface LibraryItem {
  id: string;
  name: string;
  kind: AttachmentKind;
  source: LibrarySource;
  mimeType: string;
  size: number;
  createdAt: number;
  prompt?: string;
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style?: string;
  sourceMode?: 'text-to-image' | 'image-to-image';
  extractedText?: string;
  storage: 'server' | 'local';
  /** In-memory object/data URL for rendering previews in the browser */
  previewUrl?: string;
}

