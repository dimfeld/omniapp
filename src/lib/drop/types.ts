export type DropFile = {
  id: string;
  folderId: string;
  /** Path inside the folder. It can contain "/" for files from a dropped directory. */
  name: string;
  size: number;
  received: number;
  mimeType: string;
  lastModified: number | null;
  createdAt: number;
  updatedAt: number;
  complete: boolean;
};

export type DropFolder = {
  id: string;
  /** Name set by the user. When it is null, the UI shows a name made from the files. */
  name: string | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  files: DropFile[];
};

export type DropListing = {
  folders: DropFolder[];
  ttlMs: number;
  chunkSize: number;
  usedBytes: number;
  freeBytes: number | null;
};

export type NewDropFile = {
  name: string;
  size: number;
  mimeType?: string;
  lastModified?: number | null;
};
