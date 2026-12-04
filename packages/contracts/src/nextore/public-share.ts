/** One entry of a shared folder. */
export interface NextorePublicShareItem {
  id: number;
  name: string;
  /** A file streams its bytes; a folder opens its own children. */
  kind: 'file' | 'folder';
  /** Present for files only. */
  contentUrl: string | null;
  /** Present for folders only. */
  childrenUrl: string | null;
}

/** One file inside a shared Release ZIP. */
export interface NextorePublicArchiveEntry {
  /** Path relative to the ZIP root, already normalized and traversal-checked. */
  path: string;
  /** Last path segment, for display. */
  name: string;
  size: number;
  mimeType: string;
  /** Same-origin URL the share page may frame or download. */
  url: string;
}

/** File listing for a shared Release ZIP. */
export interface NextorePublicArchiveDescriptor {
  entries: NextorePublicArchiveEntry[];
  /** Root entry page the viewer should open first, if the ZIP has one. */
  entryUrl: string | null;
  /** True when the listing was capped; every file is still streamable by path. */
  truncated: boolean;
}

/** Descriptor returned to the branded share page. */
export interface NextorePublicShareDescriptor {
  /** A file streams directly; a folder lists its children. */
  kind: 'file' | 'folder';
  fileName: string | null;
  previewOnly: boolean;
  expiresAt: string | null;
  /** Present for files only. */
  contentUrl: string | null;
  /** Present for a file share whose bytes are a Release ZIP. */
  archiveUrl?: string | null;
  /** Present for folders only. */
  items: NextorePublicShareItem[];
}

/** Failure payload when a key cannot be served on the branded page. */
export interface NextorePublicShareFailure {
  error: string;
  fallbackUrl: string;
}
