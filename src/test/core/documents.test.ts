import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inflateSync } from 'zlib';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { attachFile } from '../../core/context/fileAttachment';
import { findMentions, mentionToken } from '../../core/context/mentions';
import { describeBinary, detectFileType } from '../../core/documents/fileType';
import { DocumentError, formatPages, loadCanvas, parsePageRange, readPdf } from '../../core/documents/pdf';
import { downscale, encodePng } from '../../core/documents/png';
import { readFileTool } from '../../core/tools/builtin/fileTools';
import { ctxFor, makeWorkspace } from './tools.test';

/** An opaque RGB(A) image as PNG bytes (built with our own encoder). */
function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data.set([...rgb, 255], i);
  }
  return encodePng({ width: w, height: h, data });
}

/**
 * pages: text pages ("t:<text>"), scanned pages ("scan": a full-page image, no text),
 * pages with a figure ("fig:<text>": text plus a large image).
 */
async function makePdf(pages: string[], meta: { title?: string; author?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (meta.title) {
    doc.setTitle(meta.title);
  }
  if (meta.author) {
    doc.setAuthor(meta.author);
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const img = await doc.embedPng(solidPng(120, 160, [200, 200, 200]));
  for (const spec of pages) {
    const page = doc.addPage([600, 800]);
    if (spec === 'scan') {
      page.drawImage(img, { x: 0, y: 0, width: 600, height: 800 });
      continue;
    }
    const [kind, text] = [spec.slice(0, spec.indexOf(':')), spec.slice(spec.indexOf(':') + 1)];
    text.split('\n').forEach((line, i) => page.drawText(line, { x: 40, y: 760 - i * 16, size: 11, font }));
    if (kind === 'fig') {
      page.drawImage(img, { x: 100, y: 100, width: 300, height: 400 });
    }
    if (kind === 'chart') {
      // a vector bar chart: no embedded image, only drawing operations
      for (let i = 0; i < 5; i++) {
        page.drawRectangle({ x: 60 + i * 80, y: 100, width: 40, height: 40 + i * 60, color: rgb(0.2, 0.4, 0.8) });
      }
    }
    if (kind === 't') {
      page.drawLine({ start: { x: 40, y: 755 }, end: { x: 200, y: 755 } }); // a rule under the heading is not "graphics"
    }
  }
  return doc.save();
}

suite('core: PNG encoding', () => {
  test('encodes greyscale, RGB and RGBA images that zlib can read back', () => {
    const grey = solidPng(4, 3, [9, 9, 9]);
    assert.strictEqual(grey.subarray(1, 4).toString(), 'PNG');
    assert.strictEqual(grey[25], 0); // colour type: greyscale
    const rgb = solidPng(4, 3, [1, 2, 3]);
    assert.strictEqual(rgb[25], 2);
    const rgba = encodePng({ width: 1, height: 1, data: new Uint8Array([1, 2, 3, 4]) });
    assert.strictEqual(rgba[25], 6);
    // IDAT payload inflates to (1 filter byte + width * channels) per row
    const idat = rgb.indexOf('IDAT');
    const len = rgb.readUInt32BE(idat - 4);
    assert.strictEqual(inflateSync(rgb.subarray(idat + 4, idat + 4 + len)).length, 3 * (1 + 4 * 3));
  });

  test('downscales the longer side, keeping the aspect ratio', () => {
    const img = { width: 400, height: 200, data: new Uint8Array(400 * 200 * 4).fill(100) };
    const small = downscale(img, 100);
    assert.deepStrictEqual([small.width, small.height], [100, 50]);
    assert.strictEqual(small.data[0], 100);
    assert.strictEqual(downscale(img, 1000), img);
  });
});

suite('core: file types', () => {
  test('tells PDFs, images, known binaries and text apart', () => {
    assert.strictEqual(detectFileType(Buffer.from('%PDF-1.7\n'), 'a.pdf').kind, 'pdf');
    assert.strictEqual(detectFileType(solidPng(1, 1, [0, 0, 0]), 'x.png').mimeType, 'image/png');
    assert.match(detectFileType(Buffer.from('PK\x03\x04rest'), 'r.docx').description, /Word document/);
    assert.strictEqual(detectFileType(Buffer.from('PK\x03\x04rest'), 'a.zip').description, 'ZIP archive');
    assert.strictEqual(detectFileType(Buffer.from('SQLite format 3\0xx'), 'db').description, 'SQLite database');
    assert.strictEqual(detectFileType(Buffer.from('hello\nworld'), 'a.txt').kind, 'text');
    assert.strictEqual(detectFileType(Buffer.from([1, 2, 0, 4]), 'blob').kind, 'binary');
    assert.match(describeBinary('a.zip', 2048, detectFileType(Buffer.from('PK\x03\x04'), 'a.zip')), /ZIP archive, 2 KB.*unzip -l/);
  });
});

suite('core: PDF reading', () => {
  test('page ranges', () => {
    assert.deepStrictEqual(parsePageRange('1-3, 5', 10), [1, 2, 3, 5]);
    assert.deepStrictEqual(parsePageRange('8-', 10), [8, 9, 10]);
    assert.deepStrictEqual(parsePageRange('9-20', 10), [9, 10]);
    assert.throws(() => parsePageRange('11', 10), DocumentError);
    assert.throws(() => parsePageRange('abc', 10), /Invalid page range/);
    assert.strictEqual(formatPages([1, 2, 3, 5, 7, 8]), '1-3, 5, 7-8');
  });

  test('metadata, page text and how to read more', async function () {
    this.timeout(20000);
    const pdf = await makePdf(
      Array.from({ length: 12 }, (_, i) => `t:Heading ${i + 1}\nBody of page ${i + 1}`),
      { title: 'Quarterly Report', author: 'Ada' }
    );
    const r = await readPdf(pdf, { maxChars: 100_000, vision: false, shownPath: 'docs/q.pdf', size: 2048 });
    assert.strictEqual(r.totalPages, 12);
    assert.deepStrictEqual(r.pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); // first pages only, without a range
    assert.match(r.text, /^docs\/q\.pdf — PDF, 12 pages, 2 KB, title "Quarterly Report", author Ada/);
    assert.match(r.text, /Showing pages 1-10 of 12\. Read more with read_file \(path "docs\/q\.pdf", pages "11-12"\)/);
    assert.match(r.text, /--- Page 3 ---\nHeading 3\nBody of page 3/);

    const range = await readPdf(pdf, { pages: '11-12', maxChars: 100_000, vision: false, shownPath: 'q.pdf' });
    assert.deepStrictEqual(range.pages, [11, 12]);
    assert.match(range.text, /Body of page 12/);
    assert.doesNotMatch(range.text, /Body of page 1\n/);
  });

  test('stops at the character budget', async function () {
    this.timeout(20000);
    const long = Array.from({ length: 30 }, (_, i) => `line ${i} with some words in it`).join('\n');
    const pdf = await makePdf(['t:' + long, 't:' + long, 't:' + long]);
    const r = await readPdf(pdf, { maxChars: 1200, vision: false, shownPath: 'x.pdf' });
    assert.deepStrictEqual(r.pages, [1]);
    assert.ok(r.truncated);
    assert.match(r.text, /Showing page 1 of 3 \(cut to fit\)/);
  });

  test('pages with something to see are rendered for vision models: scans, pictures, vector charts', async function () {
    this.timeout(30000);
    assert.ok(await loadCanvas(), '@napi-rs/canvas should load on this platform');
    const pdf = await makePdf([
      't:Introduction text for the report',
      'scan',
      'fig:A figure of the results below',
      'chart:Sales by quarter',
    ]);
    const seen = await readPdf(pdf, { maxChars: 100_000, vision: true, shownPath: 's.pdf' });
    // the text-only page (with a rule under its heading) is not rendered
    assert.deepStrictEqual(
      seen.images.map(i => [i.label, i.mimeType]),
      [
        ['page 2 (scanned page)', 'image/jpeg'],
        ['page 3', 'image/png'],
        ['page 4', 'image/png'],
      ],
      seen.text
    );
    // real renderings of the whole page at the model's image size (600x800 pt → 1176x1568 px)
    const png = Buffer.from(seen.images[2].data, 'base64');
    assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');
    assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1176, 1568]);
    assert.ok(seen.images.every(i => i.from === 's.pdf'));
    assert.match(seen.text, /Images attached below: page 2 \(scanned page\); page 3; page 4\./);
    assert.match(seen.text, /--- Page 2 \(scanned\) ---\n\[No text layer: the page is an image — see the attached image\.\]/);
  });

  test('without rendering, the embedded pictures are sent instead', async function () {
    this.timeout(20000);
    const pdf = await makePdf(['t:Introduction text for the report', 'scan', 'fig:A figure of the results below', 'chart:Vector only']);
    const seen = await readPdf(pdf, { maxChars: 100_000, vision: true, shownPath: 's.pdf', render: false });
    assert.deepStrictEqual(
      seen.images.map(i => i.label),
      ['page 2 (scanned page)', 'page 3, figure 1']
    );
    assert.ok(seen.images.every(i => i.mimeType === 'image/png'));
  });

  test('models that cannot see images get no images, and a note on scanned pages', async function () {
    this.timeout(20000);
    const pdf = await makePdf(['t:Introduction text for the report', 'scan']);

    const blind = await readPdf(pdf, { maxChars: 100_000, vision: false, shownPath: 's.pdf' });
    assert.strictEqual(blind.images.length, 0);
    assert.match(blind.text, /--- Page 2 \(scanned\) ---\n\[No text layer: the page is an image\. A model that can see images is needed/);
  });

  test('limits the images per read and says which pages were left out', async function () {
    this.timeout(20000);
    const pdf = await makePdf(['scan', 'scan', 'scan']);
    const r = await readPdf(pdf, { maxChars: 100_000, vision: true, shownPath: 's.pdf', maxImages: 2 });
    assert.strictEqual(r.images.length, 2);
    assert.match(r.text, /More images on page 3 were left out \(limit 2 per read\)/);
  });

  test('a broken PDF is a clear error', async () => {
    await assert.rejects(
      readPdf(Buffer.from('%PDF-1.4 garbage'), { maxChars: 1000, vision: false, shownPath: 'bad.pdf' }),
      /bad\.pdf could not be read as a PDF/
    );
  });
});

suite('core: read_file on PDFs and binary files', () => {
  test('reads PDF pages, with images for vision models', async function () {
    this.timeout(20000);
    const root = makeWorkspace();
    fs.writeFileSync(path.join(root, 'spec.pdf'), await makePdf(['t:First page text here', 'scan', 't:Third page text here']));
    const r = await readFileTool.execute({ path: 'spec.pdf', pages: '2-3' }, { ...ctxFor(root), vision: true });
    assert.match(r.content, /spec\.pdf — PDF, 3 pages/);
    assert.match(r.content, /Third page text here/);
    assert.strictEqual(r.images?.length, 1);
    await assert.rejects(readFileTool.execute({ path: 'spec.pdf', pages: '9' }, ctxFor(root)), /has 3 pages; page 9 does not exist/);
    assert.strictEqual(readFileTool.summarize({ path: 'spec.pdf', pages: '2-3' }), 'Read spec.pdf (pages 2-3)');
  });

  test('describes other binary files instead of failing; pages only for PDFs', async () => {
    const root = makeWorkspace();
    fs.writeFileSync(path.join(root, 'data.zip'), Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(100)]));
    const r = await readFileTool.execute({ path: 'data.zip' }, ctxFor(root));
    assert.match(r.content, /data\.zip: ZIP archive.*binary file/);
    assert.ok(!r.isError);
    await assert.rejects(readFileTool.execute({ path: 'data.zip', pages: '1' }, ctxFor(root)), /pages only applies to PDFs/);
  });
});

suite('core: attaching files', () => {
  test('a PDF from outside the workspace is copied to the scratch folder and read from there', async function () {
    this.timeout(20000);
    const root = makeWorkspace();
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-scratch-'));
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-upload-')), 'report.pdf');
    fs.writeFileSync(outside, await makePdf(Array.from({ length: 3 }, (_, i) => `t:Report page ${i + 1}`)));
    const r = await attachFile(outside, {
      workspaceRoot: root,
      scratchDir: scratch,
      vision: false,
      budgetChars: 50_000,
      mention: '@report.pdf',
    });
    assert.strictEqual(r.error, undefined);
    const att = r.parts[0];
    assert.ok(att.type === 'attachment');
    assert.strictEqual(att.path, '$CODEPILOT_SCRATCH/attachments/report.pdf');
    assert.strictEqual(att.detail, 'PDF, 3 pages');
    assert.strictEqual(att.mention, '@report.pdf');
    assert.match(att.content, /Report page 2/);
    assert.ok(fs.existsSync(path.join(scratch, 'attachments', 'report.pdf')));

    // attaching it again reuses the copy
    await attachFile(outside, { workspaceRoot: root, scratchDir: scratch, vision: false, budgetChars: 50_000 });
    assert.deepStrictEqual(fs.readdirSync(path.join(scratch, 'attachments')), ['report.pdf']);
  });

  test('text, binary and image files; images need a vision model', async () => {
    const root = makeWorkspace();
    fs.writeFileSync(path.join(root, 'notes.md'), 'hello notes');
    fs.writeFileSync(path.join(root, 'app.db'), Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(64)]));
    fs.writeFileSync(path.join(root, 'shot.png'), solidPng(2, 2, [1, 2, 3]));
    const opts = { workspaceRoot: root, vision: false, budgetChars: 10_000 };

    const text = (await attachFile('notes.md', opts)).parts[0];
    assert.ok(text.type === 'attachment' && text.content === 'hello notes' && text.path === 'notes.md');

    const db = (await attachFile('app.db', opts)).parts[0];
    assert.ok(db.type === 'attachment');
    assert.match(db.content, /SQLite database.*sqlite3/);

    assert.match((await attachFile('shot.png', opts)).error ?? '', /can't see images/);
    const img = (await attachFile('shot.png', { ...opts, vision: true })).parts[0];
    assert.ok(img.type === 'image' && img.mimeType === 'image/png' && img.label === 'shot.png');

    assert.match((await attachFile('missing.txt', opts)).error ?? '', /File not found/);
  });
});

suite('core: inline @references', () => {
  test('finds paths, quoted paths and the special references', () => {
    const ms = findMentions('compare @src/a.ts with @"docs/my notes.md", see @src/core/ and @Problems.');
    assert.deepStrictEqual(
      ms.map(m => [m.raw, m.target]),
      [
        ['@src/a.ts', 'src/a.ts'],
        ['@"docs/my notes.md"', 'docs/my notes.md'],
        ['@src/core/', 'src/core/'],
        ['@Problems', 'problems'],
      ]
    );
    const text = 'see @src/a.ts.';
    const [m] = findMentions(text);
    assert.strictEqual(text.slice(m.start, m.end), '@src/a.ts');
  });

  test('ignores emails, code and decorators in code', () => {
    assert.deepStrictEqual(findMentions('mail me@example.com'), []);
    assert.deepStrictEqual(findMentions('use `@Override` here\n```\n@decorator\n```'), []);
    assert.deepStrictEqual(
      findMentions('(@a.ts)').map(m => m.target),
      ['a.ts']
    );
  });

  test('tokens quote paths with spaces', () => {
    assert.strictEqual(mentionToken('src/a.ts'), '@src/a.ts');
    assert.strictEqual(mentionToken('my docs/a b.md'), '@"my docs/a b.md"');
  });
});
