/**
 * What kind of file this is, from its first bytes (and its name as a tie-breaker): text, an image
 * the model can look at, a PDF we can extract, or another binary file we can only describe.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import { formatBytes, sniffImage } from '../util/images';

export type FileKind = 'text' | 'image' | 'pdf' | 'binary';

export interface FileType {
  kind: FileKind;
  /** for images and PDFs */
  mimeType?: string;
  /** e.g. "PDF document", "ZIP archive", "SQLite database" */
  description: string;
}

/** Bytes read from the start of a file to decide its type. */
export const HEAD_BYTES = 8192;

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, s: string, at = 0) =>
  startsWith(
    b,
    [...s].map(c => c.charCodeAt(0)),
    at
  );

const OFFICE: Record<string, string> = {
  '.docx': 'Word document',
  '.xlsx': 'Excel workbook',
  '.pptx': 'PowerPoint presentation',
  '.odt': 'OpenDocument text',
  '.ods': 'OpenDocument spreadsheet',
  '.odp': 'OpenDocument presentation',
  '.jar': 'Java archive',
  '.apk': 'Android package',
  '.vsix': 'VS Code extension package',
  '.epub': 'EPUB e-book',
};

/** A binary signature we recognise, or undefined. */
function binaryKind(b: Uint8Array, ext: string): string | undefined {
  if (ascii(b, 'PK\x03\x04') || ascii(b, 'PK\x05\x06')) {
    return OFFICE[ext] ? `${OFFICE[ext]} (ZIP-based)` : 'ZIP archive';
  }
  if (startsWith(b, [0x1f, 0x8b])) {
    return 'gzip-compressed file';
  }
  if (startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return '7-Zip archive';
  }
  if (ascii(b, 'Rar!')) {
    return 'RAR archive';
  }
  if (ascii(b, 'ustar', 257)) {
    return 'tar archive';
  }
  if (startsWith(b, [0x42, 0x5a, 0x68])) {
    return 'bzip2-compressed file';
  }
  if (startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
    return 'xz-compressed file';
  }
  if (ascii(b, 'SQLite format 3\0')) {
    return 'SQLite database';
  }
  if (startsWith(b, [0x7f, 0x45, 0x4c, 0x46])) {
    return 'ELF executable or library';
  }
  if (ascii(b, 'MZ')) {
    return 'Windows executable or DLL';
  }
  if (startsWith(b, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(b, [0xfe, 0xed, 0xfa, 0xcf]) || startsWith(b, [0xca, 0xfe, 0xba, 0xbe])) {
    return ext === '.class' ? 'Java class file' : 'Mach-O executable or Java class file';
  }
  if (ascii(b, '\0asm')) {
    return 'WebAssembly module';
  }
  if (ascii(b, 'wOFF') || ascii(b, 'wOF2')) {
    return 'web font';
  }
  if (ascii(b, 'OTTO') || startsWith(b, [0x00, 0x01, 0x00, 0x00, 0x00])) {
    return 'font';
  }
  if (ascii(b, 'ID3') || startsWith(b, [0xff, 0xfb])) {
    return 'MP3 audio';
  }
  if (ascii(b, 'RIFF') && ascii(b, 'WAVE', 8)) {
    return 'WAV audio';
  }
  if (ascii(b, 'RIFF') && ascii(b, 'AVI ', 8)) {
    return 'AVI video';
  }
  if (ascii(b, 'ftyp', 4)) {
    return 'MP4 / QuickTime media';
  }
  if (ascii(b, 'OggS')) {
    return 'Ogg media';
  }
  if (ascii(b, 'fLaC')) {
    return 'FLAC audio';
  }
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) {
    return 'Matroska / WebM video';
  }
  if (ascii(b, 'PAR1')) {
    return 'Parquet data file';
  }
  if (startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return 'legacy Microsoft Office document';
  }
  if (ascii(b, '8BPS')) {
    return 'Photoshop image';
  }
  if (ascii(b, 'II*\0') || ascii(b, 'MM\0*')) {
    return 'TIFF image';
  }
  return undefined;
}

/** Text unless it has NUL bytes or many control characters in the first bytes. */
function looksText(b: Uint8Array): boolean {
  let control = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 0) {
      return false;
    }
    if (c < 8 || (c > 13 && c < 32 && c !== 27)) {
      control++;
    }
  }
  return control <= b.length * 0.02;
}

export function detectFileType(head: Uint8Array, name: string): FileType {
  if (ascii(head, '%PDF-')) {
    return { kind: 'pdf', mimeType: 'application/pdf', description: 'PDF document' };
  }
  const image = sniffImage(head);
  if (image) {
    return { kind: 'image', mimeType: image, description: `${image.slice(6).toUpperCase()} image` };
  }
  const ext = path.extname(name).toLowerCase();
  const known = binaryKind(head, ext);
  if (known) {
    return { kind: 'binary', description: known };
  }
  if (head.length === 0 || looksText(head)) {
    return { kind: 'text', description: 'text file' };
  }
  return { kind: 'binary', description: 'binary file' };
}

/** The type of a file on disk (reads only its first bytes). */
export async function fileTypeOf(abs: string): Promise<FileType> {
  const fh = await fs.open(abs, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(head, 0, HEAD_BYTES, 0);
    return detectFileType(head.subarray(0, bytesRead), abs);
  } finally {
    await fh.close();
  }
}

/** What the model is told about a binary file it can't read as text. */
export function describeBinary(shown: string, size: number, type: FileType): string {
  const d = type.description;
  let hint = 'If you need to know more, inspect it with a suitable command-line tool.';
  if (/ZIP-based/.test(d) && /Word|Excel|PowerPoint|OpenDocument/.test(d)) {
    hint = `Its text can't be extracted here yet. If a converter is installed (e.g. pandoc for Word, or python with openpyxl / python-pptx), you can convert it with run_command; otherwise ask the user to export it as PDF or text.`;
  } else if (/archive|compressed/.test(d)) {
    hint = 'List or extract its contents with a command if needed (e.g. `unzip -l`, `tar -tf`, `7z l`).';
  } else if (/SQLite/.test(d)) {
    hint = 'Query it with the sqlite3 command if it is installed (e.g. `sqlite3 file ".tables"`).';
  } else if (/executable|library|WebAssembly|class file/.test(d)) {
    hint = 'It is compiled code; work from its source instead if possible.';
  }
  return `${shown}: ${d}, ${formatBytes(size)}. This is a binary file, so its content can't be shown as text. ${hint}`;
}
