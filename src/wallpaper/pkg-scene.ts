/**
 * 纯浏览器端 Wallpaper Engine `scene.pkg` / `.tex` 二进制解包器（零 Node / Native 依赖）：
 * - PKGV 容器目录解析 + 纯 JS LZ4 块解压（含块链）
 * - TEXV0005 / TEXI0001 / TEXB0001..0004 解析
 * - 优先提取作者内嵌在 TEXB0004 里的 MP4 视频流（可真动态播放）
 * - 次选提取主背景高清贴图（内嵌 PNG/JPEG/WebP，或纯 JS 解码 RGBA8888 / DXT1 / DXT3 / DXT5）
 */

export const MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024;
export const MAX_PKG_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_TEX_IMAGE_PIXELS = 36_000_000;

const utf8 = new TextDecoder('utf-8');
const HELPER_TEX_RE = /(?:^|[/\\._-])(?:mask|lut|flow|ripple|normal|rough|metal|ao|depth|noise|cloud|particle|glow|flare|shadow|lightmap|alpha|opacity|gradient|cursor|font|clock|vignette|sprite|overlay|foreground|watermark|logo|button|solid|black)(?:[/\\._-]|$)|(?:^|[/\\])(?:workshop|models|effects)[/\\]|(?:comp\s*1_|1比1|16比9|赞助|按钮)/i;

class BinaryReader {
  readonly view: DataView;
  pos = 0;

  constructor(readonly data: Uint8Array, readonly label = 'pkg') {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get remaining(): number {
    return this.view.byteLength - this.pos;
  }

  private need(n: number): void {
    if (n < 0 || this.pos + n > this.view.byteLength) {
      throw new RangeError(`${this.label}: unexpected EOF`);
    }
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64(): number {
    const lo = this.u32();
    const hi = this.u32();
    return hi * 0x100000000 + lo;
  }

  bytes(n: number): Uint8Array {
    this.need(n);
    const sub = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return sub;
  }

  sizedString(maxLen = 4096): string {
    const len = this.i32();
    if (len < 0 || len > maxLen) throw new Error(`${this.label}: invalid string length ${len}`);
    return utf8.decode(this.bytes(len));
  }

  nstring(maxLen = 65536): string {
    const start = this.pos;
    const limit = Math.min(this.view.byteLength, start + maxLen);
    let end = start;
    while (end < limit && this.view.getUint8(end) !== 0) end++;
    if (end >= limit) throw new Error(`${this.label}: unterminated string`);
    const out = utf8.decode(this.data.subarray(start, end));
    this.pos = end + 1;
    return out;
  }
}

/** 解压单个原始 LZ4 块（用于 PKGV LZ4 块链与 TEXB mipmap）。 */
export function lz4DecompressBlock(src: Uint8Array, dstSize: number): Uint8Array {
  if (!Number.isInteger(dstSize) || dstSize < 0 || dstSize > MAX_DECOMPRESSED_BYTES) {
    throw new Error(`lz4: size out of bounds (${dstSize})`);
  }
  if (dstSize === 0) return new Uint8Array(0);
  const dst = new Uint8Array(dstSize);
  let ip = 0;
  let op = 0;

  while (ip < src.length) {
    const token = src[ip++];
    let literalLen = token >>> 4;
    if (literalLen === 15) {
      let s: number;
      do {
        if (ip >= src.length) throw new Error('lz4: truncated literal length');
        s = src[ip++];
        literalLen += s;
      } while (s === 255);
    }
    if (ip + literalLen > src.length || op + literalLen > dstSize) {
      throw new Error('lz4: literal out of bounds');
    }
    dst.set(src.subarray(ip, ip + literalLen), op);
    ip += literalLen;
    op += literalLen;
    if (ip >= src.length) break;

    if (ip + 2 > src.length) throw new Error('lz4: truncated offset');
    const offset = src[ip] | (src[ip + 1] << 8);
    ip += 2;
    if (offset === 0 || offset > op) throw new Error(`lz4: invalid offset ${offset}`);

    let matchLen = token & 0x0f;
    if (matchLen === 15) {
      let s: number;
      do {
        if (ip >= src.length) throw new Error('lz4: truncated match length');
        s = src[ip++];
        matchLen += s;
      } while (s === 255);
    }
    matchLen += 4;
    if (op + matchLen > dstSize) throw new Error('lz4: match out of bounds');
    if (offset >= matchLen) {
      dst.copyWithin(op, op - offset, op - offset + matchLen);
    } else if (offset === 1) {
      dst.fill(dst[op - 1], op, op + matchLen);
    } else {
      dst.copyWithin(op, op - offset, op);
      // Each copy doubles the span of the repeated pattern already in the output.
      for (let copied = offset; copied < matchLen; copied *= 2) {
        dst.copyWithin(op + copied, op, op + Math.min(copied, matchLen - copied));
      }
    }
    op += matchLen;
  }

  if (op !== dstSize) throw new Error(`lz4: decoded ${op}, expected ${dstSize}`);
  return dst;
}

/** 探测并解压 PKGV 内的 LZ4 块链：`[u64 origSize][i32 decomp][i32 comp][bytes]...` */
function maybeDecompressPkgEntry(raw: Uint8Array): Uint8Array {
  if (raw.length < 16) return raw;
  try {
    const r = new BinaryReader(raw, 'pkg-lz4');
    const origSize = r.u64();
    if (!Number.isSafeInteger(origSize) || origSize <= 0 || origSize > MAX_DECOMPRESSED_BYTES) return raw;
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (r.remaining > 0) {
      if (r.remaining < 8) return raw;
      const decompSize = r.i32();
      const compSize = r.i32();
      if (decompSize <= 0 || compSize <= 0 || compSize > r.remaining || total + decompSize > origSize) return raw;
      const comp = r.bytes(compSize);
      chunks.push(lz4DecompressBlock(comp, decompSize));
      total += decompSize;
    }
    if (total !== origSize) return raw;
    const out = new Uint8Array(origSize);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  } catch {
    return raw;
  }
}

export interface PkgEntry {
  path: string;
  offset: number;
  size: number;
}

export interface PkgArchive {
  magic: string;
  dataStart: number;
  entries: PkgEntry[];
}

const MAX_PKG_ENTRIES = 20_000;
const MAX_PKG_PATH_BYTES = 1024;

function readPkgDirectory(bytes: Uint8Array, archiveSize: number, rejectTruncated = false): PkgArchive | null {
  const r = new BinaryReader(bytes, 'pkg');
  const magic = r.sizedString(32);
  if (!/^PKGV\d{4}$/.test(magic)) return null;
  const count = r.i32();
  if (count < 0 || count > MAX_PKG_ENTRIES) return null;
  const entries: PkgEntry[] = [];
  for (let i = 0; i < count; i++) {
    const path = r.sizedString(MAX_PKG_PATH_BYTES);
    const offset = r.u32();
    const size = r.u32();
    entries.push({ path, offset, size });
  }
  const dataStart = r.pos;
  if (rejectTruncated && entries.some(e => e.size > 0 && dataStart + e.offset + e.size > archiveSize)) return null;
  const valid = entries.filter(e => e.size > 0 && e.size <= MAX_PKG_ENTRY_BYTES
    && dataStart + e.offset + e.size <= archiveSize);
  return { magic, dataStart, entries: valid };
}

export function parsePkgIndex(bytes: Uint8Array): PkgArchive | null {
  try {
    return readPkgDirectory(bytes, bytes.length);
  } catch {
    return null;
  }
}

/** Read just the directory when deciding whether to import or restore a full scene. */
export async function readScenePackageIndex(blob: Blob): Promise<PkgArchive | null> {
  const limit = Math.min(blob.size, 40 + MAX_PKG_ENTRIES * (12 + MAX_PKG_PATH_BYTES));
  let length = Math.min(limit, 64 * 1024);
  for (;;) {
    const prefix = new Uint8Array(await blob.slice(0, length).arrayBuffer());
    try {
      return readPkgDirectory(prefix, blob.size, true);
    } catch (err) {
      if (!(err instanceof RangeError) || length >= limit) return null;
      length = Math.min(limit, length * 2);
    }
  }
}

export function readPkgEntry(bytes: Uint8Array, archive: PkgArchive, entry: PkgEntry): Uint8Array {
  const start = archive.dataStart + entry.offset;
  const raw = bytes.subarray(start, start + entry.size);
  return maybeDecompressPkgEntry(raw);
}

function findMp4MagicOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 8, 256);
  for (let i = 4; i <= limit; i++) {
    if (bytes[i] === 0x66 && bytes[i + 1] === 0x74 && bytes[i + 2] === 0x79 && bytes[i + 3] === 0x70) {
      return i - 4;
    }
  }
  return -1;
}

function findWebmMagicOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 4, 256);
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] === 0x1a && bytes[i + 1] === 0x45 && bytes[i + 2] === 0xdf && bytes[i + 3] === 0xa3) {
      return i;
    }
  }
  return -1;
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  return null;
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const DXT3_ALPHA4 = new Uint32Array(16);
for (let i = 0; i < 16; i++) DXT3_ALPHA4[i] = (((i << 4) | i) << 24) >>> 0;

// DXT decoders consume the palette synchronously before reading the next block.
const dxtPalette = new Uint8Array(16);
const dxtPal32 = new Uint32Array(4);
const dxtAlphas32 = new Uint32Array(8);

function decodeDxtColorBlock(src: Uint8Array, off: number, opaqueOnly: boolean): Uint8Array {
  const c0 = src[off] | (src[off + 1] << 8);
  const c1 = src[off + 2] | (src[off + 3] << 8);
  const pal = dxtPalette;
  const r0 = pal[0] = ((c0 >> 8) & 248) | (c0 >> 13);
  const g0 = pal[1] = ((c0 >> 3) & 252) | ((c0 >> 9) & 3);
  const b0 = pal[2] = ((c0 & 31) << 3) | ((c0 >> 2) & 7);
  const r1 = pal[4] = ((c1 >> 8) & 248) | (c1 >> 13);
  const g1 = pal[5] = ((c1 >> 3) & 252) | ((c1 >> 9) & 3);
  const b1 = pal[6] = ((c1 & 31) << 3) | ((c1 >> 2) & 7);
  pal[3] = pal[7] = pal[11] = 255;
  if (opaqueOnly || c0 > c1) {
    pal[15] = 255;
    pal[8] = Math.trunc((2 * r0 + r1 + 1) / 3);
    pal[9] = Math.trunc((2 * g0 + g1 + 1) / 3);
    pal[10] = Math.trunc((2 * b0 + b1 + 1) / 3);
    pal[12] = Math.trunc((r0 + 2 * r1 + 1) / 3);
    pal[13] = Math.trunc((g0 + 2 * g1 + 1) / 3);
    pal[14] = Math.trunc((b0 + 2 * b1 + 1) / 3);
  } else {
    pal[8] = (r0 + r1) >> 1;
    pal[9] = (g0 + g1) >> 1;
    pal[10] = (b0 + b1) >> 1;
    pal[12] = pal[13] = pal[14] = pal[15] = 0;
  }
  return pal;
}

function decodeDxt1Palette32(src: Uint8Array, off: number): void {
  const c0 = src[off] | (src[off + 1] << 8);
  const c1 = src[off + 2] | (src[off + 3] << 8);
  const r0 = ((c0 >> 8) & 248) | (c0 >> 13);
  const g0 = ((c0 >> 3) & 252) | ((c0 >> 9) & 3);
  const b0 = ((c0 & 31) << 3) | ((c0 >> 2) & 7);
  const r1 = ((c1 >> 8) & 248) | (c1 >> 13);
  const g1 = ((c1 >> 3) & 252) | ((c1 >> 9) & 3);
  const b1 = ((c1 & 31) << 3) | ((c1 >> 2) & 7);
  dxtPal32[0] = ((0xff << 24) | (b0 << 16) | (g0 << 8) | r0) >>> 0;
  dxtPal32[1] = ((0xff << 24) | (b1 << 16) | (g1 << 8) | r1) >>> 0;
  if (c0 > c1) {
    const r2 = Math.trunc((2 * r0 + r1 + 1) / 3);
    const g2 = Math.trunc((2 * g0 + g1 + 1) / 3);
    const b2 = Math.trunc((2 * b0 + b1 + 1) / 3);
    const r3 = Math.trunc((r0 + 2 * r1 + 1) / 3);
    const g3 = Math.trunc((g0 + 2 * g1 + 1) / 3);
    const b3 = Math.trunc((b0 + 2 * b1 + 1) / 3);
    dxtPal32[2] = ((0xff << 24) | (b2 << 16) | (g2 << 8) | r2) >>> 0;
    dxtPal32[3] = ((0xff << 24) | (b3 << 16) | (g3 << 8) | r3) >>> 0;
  } else {
    dxtPal32[2] = ((0xff << 24) | (((b0 + b1) >> 1) << 16) | (((g0 + g1) >> 1) << 8) | ((r0 + r1) >> 1)) >>> 0;
    dxtPal32[3] = 0;
  }
}

function decodeDxtRgb24(src: Uint8Array, off: number): void {
  const c0 = src[off] | (src[off + 1] << 8);
  const c1 = src[off + 2] | (src[off + 3] << 8);
  const r0 = ((c0 >> 8) & 248) | (c0 >> 13);
  const g0 = ((c0 >> 3) & 252) | ((c0 >> 9) & 3);
  const b0 = ((c0 & 31) << 3) | ((c0 >> 2) & 7);
  const r1 = ((c1 >> 8) & 248) | (c1 >> 13);
  const g1 = ((c1 >> 3) & 252) | ((c1 >> 9) & 3);
  const b1 = ((c1 & 31) << 3) | ((c1 >> 2) & 7);
  dxtPal32[0] = (b0 << 16) | (g0 << 8) | r0;
  dxtPal32[1] = (b1 << 16) | (g1 << 8) | r1;
  const r2 = Math.trunc((2 * r0 + r1 + 1) / 3);
  const g2 = Math.trunc((2 * g0 + g1 + 1) / 3);
  const b2 = Math.trunc((2 * b0 + b1 + 1) / 3);
  const r3 = Math.trunc((r0 + 2 * r1 + 1) / 3);
  const g3 = Math.trunc((g0 + 2 * g1 + 1) / 3);
  const b3 = Math.trunc((b0 + 2 * b1 + 1) / 3);
  dxtPal32[2] = (b2 << 16) | (g2 << 8) | r2;
  dxtPal32[3] = (b3 << 16) | (g3 << 8) | r3;
}

export function decodeDxt1(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  let srcOff = 0;
  if (!IS_LITTLE_ENDIAN) {
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        if (srcOff + 8 > src.length) return out;
        const pal = decodeDxtColorBlock(src, srcOff, false);
        const bits = (src[srcOff + 4] | (src[srcOff + 5] << 8) | (src[srcOff + 6] << 16) | (src[srcOff + 7] << 24)) >>> 0;
        srcOff += 8;
        const yMax = Math.min(4, height - by * 4);
        const xMax = Math.min(4, width - bx * 4);
        for (let py = 0; py < yMax; py++) {
          const y = by * 4 + py;
          for (let px = 0; px < xMax; px++) {
            const idx = ((bits >>> ((py * 4 + px) * 2)) & 3) * 4;
            const dst = (y * width + bx * 4 + px) * 4;
            out[dst] = pal[idx]; out[dst + 1] = pal[idx + 1]; out[dst + 2] = pal[idx + 2]; out[dst + 3] = pal[idx + 3];
          }
        }
      }
    }
    return out;
  }
  const out32 = new Uint32Array(out.buffer);
  for (let by = 0; by < bh; by++) {
    const y0 = by * 4;
    const yMax = Math.min(4, height - y0);
    for (let bx = 0; bx < bw; bx++) {
      if (srcOff + 8 > src.length) return out;
      decodeDxt1Palette32(src, srcOff);
      const bits = (src[srcOff + 4] | (src[srcOff + 5] << 8) | (src[srcOff + 6] << 16) | (src[srcOff + 7] << 24)) >>> 0;
      srcOff += 8;
      const x0 = bx * 4;
      const xMax = Math.min(4, width - x0);
      if (yMax === 4 && xMax === 4) {
        let dst = y0 * width + x0;
        out32[dst] = dxtPal32[bits & 3];
        out32[dst + 1] = dxtPal32[(bits >>> 2) & 3];
        out32[dst + 2] = dxtPal32[(bits >>> 4) & 3];
        out32[dst + 3] = dxtPal32[(bits >>> 6) & 3];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 8) & 3];
        out32[dst + 1] = dxtPal32[(bits >>> 10) & 3];
        out32[dst + 2] = dxtPal32[(bits >>> 12) & 3];
        out32[dst + 3] = dxtPal32[(bits >>> 14) & 3];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 16) & 3];
        out32[dst + 1] = dxtPal32[(bits >>> 18) & 3];
        out32[dst + 2] = dxtPal32[(bits >>> 20) & 3];
        out32[dst + 3] = dxtPal32[(bits >>> 22) & 3];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 24) & 3];
        out32[dst + 1] = dxtPal32[(bits >>> 26) & 3];
        out32[dst + 2] = dxtPal32[(bits >>> 28) & 3];
        out32[dst + 3] = dxtPal32[(bits >>> 30) & 3];
      } else {
        for (let py = 0; py < yMax; py++) {
          const rowBase = (y0 + py) * width + x0;
          const rowBits = bits >>> (py * 8);
          for (let px = 0; px < xMax; px++) {
            out32[rowBase + px] = dxtPal32[(rowBits >>> (px * 2)) & 3];
          }
        }
      }
    }
  }
  return out;
}

export function decodeDxt3(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  let srcOff = 0;
  if (!IS_LITTLE_ENDIAN) {
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        if (srcOff + 16 > src.length) return out;
        const aOff = srcOff;
        const cOff = srcOff + 8;
        srcOff += 16;
        const pal = decodeDxtColorBlock(src, cOff, true);
        const bits = (src[cOff + 4] | (src[cOff + 5] << 8) | (src[cOff + 6] << 16) | (src[cOff + 7] << 24)) >>> 0;
        const yMax = Math.min(4, height - by * 4);
        const xMax = Math.min(4, width - bx * 4);
        for (let py = 0; py < yMax; py++) {
          const y = by * 4 + py;
          const rowAlpha = src[aOff + py * 2] | (src[aOff + py * 2 + 1] << 8);
          for (let px = 0; px < xMax; px++) {
            const a4 = (rowAlpha >>> (px * 4)) & 0x0f;
            const idx = ((bits >>> ((py * 4 + px) * 2)) & 3) * 4;
            const dst = (y * width + bx * 4 + px) * 4;
            out[dst] = pal[idx]; out[dst + 1] = pal[idx + 1]; out[dst + 2] = pal[idx + 2]; out[dst + 3] = (a4 << 4) | a4;
          }
        }
      }
    }
    return out;
  }
  const out32 = new Uint32Array(out.buffer);
  for (let by = 0; by < bh; by++) {
    const y0 = by * 4;
    const yMax = Math.min(4, height - y0);
    for (let bx = 0; bx < bw; bx++) {
      if (srcOff + 16 > src.length) return out;
      const aOff = srcOff;
      const cOff = srcOff + 8;
      srcOff += 16;
      decodeDxtRgb24(src, cOff);
      const bits = (src[cOff + 4] | (src[cOff + 5] << 8) | (src[cOff + 6] << 16) | (src[cOff + 7] << 24)) >>> 0;
      const x0 = bx * 4;
      const xMax = Math.min(4, width - x0);
      if (yMax === 4 && xMax === 4) {
        let dst = y0 * width + x0;
        const ra0 = src[aOff] | (src[aOff + 1] << 8);
        out32[dst] = dxtPal32[bits & 3] | DXT3_ALPHA4[ra0 & 15];
        out32[dst + 1] = dxtPal32[(bits >>> 2) & 3] | DXT3_ALPHA4[(ra0 >>> 4) & 15];
        out32[dst + 2] = dxtPal32[(bits >>> 4) & 3] | DXT3_ALPHA4[(ra0 >>> 8) & 15];
        out32[dst + 3] = dxtPal32[(bits >>> 6) & 3] | DXT3_ALPHA4[(ra0 >>> 12) & 15];
        dst += width;
        const ra1 = src[aOff + 2] | (src[aOff + 3] << 8);
        out32[dst] = dxtPal32[(bits >>> 8) & 3] | DXT3_ALPHA4[ra1 & 15];
        out32[dst + 1] = dxtPal32[(bits >>> 10) & 3] | DXT3_ALPHA4[(ra1 >>> 4) & 15];
        out32[dst + 2] = dxtPal32[(bits >>> 12) & 3] | DXT3_ALPHA4[(ra1 >>> 8) & 15];
        out32[dst + 3] = dxtPal32[(bits >>> 14) & 3] | DXT3_ALPHA4[(ra1 >>> 12) & 15];
        dst += width;
        const ra2 = src[aOff + 4] | (src[aOff + 5] << 8);
        out32[dst] = dxtPal32[(bits >>> 16) & 3] | DXT3_ALPHA4[ra2 & 15];
        out32[dst + 1] = dxtPal32[(bits >>> 18) & 3] | DXT3_ALPHA4[(ra2 >>> 4) & 15];
        out32[dst + 2] = dxtPal32[(bits >>> 20) & 3] | DXT3_ALPHA4[(ra2 >>> 8) & 15];
        out32[dst + 3] = dxtPal32[(bits >>> 22) & 3] | DXT3_ALPHA4[(ra2 >>> 12) & 15];
        dst += width;
        const ra3 = src[aOff + 6] | (src[aOff + 7] << 8);
        out32[dst] = dxtPal32[(bits >>> 24) & 3] | DXT3_ALPHA4[ra3 & 15];
        out32[dst + 1] = dxtPal32[(bits >>> 26) & 3] | DXT3_ALPHA4[(ra3 >>> 4) & 15];
        out32[dst + 2] = dxtPal32[(bits >>> 28) & 3] | DXT3_ALPHA4[(ra3 >>> 8) & 15];
        out32[dst + 3] = dxtPal32[(bits >>> 30) & 3] | DXT3_ALPHA4[(ra3 >>> 12) & 15];
      } else {
        for (let py = 0; py < yMax; py++) {
          const rowBase = (y0 + py) * width + x0;
          const rowBits = bits >>> (py * 8);
          const rowAlpha = src[aOff + py * 2] | (src[aOff + py * 2 + 1] << 8);
          for (let px = 0; px < xMax; px++) {
            out32[rowBase + px] = dxtPal32[(rowBits >>> (px * 2)) & 3] | DXT3_ALPHA4[(rowAlpha >>> (px * 4)) & 15];
          }
        }
      }
    }
  }
  return out;
}

export function decodeDxt5(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  let srcOff = 0;
  if (!IS_LITTLE_ENDIAN) {
    const alphas = new Uint8Array(8);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        if (srcOff + 16 > src.length) return out;
        const a0 = src[srcOff], a1 = src[srcOff + 1];
        alphas[0] = a0; alphas[1] = a1;
        if (a0 > a1) {
          for (let k = 1; k <= 6; k++) alphas[k + 1] = Math.trunc(((7 - k) * a0 + k * a1 + 3) / 7);
        } else {
          for (let k = 1; k <= 4; k++) alphas[k + 1] = Math.trunc(((5 - k) * a0 + k * a1 + 2) / 5);
          alphas[6] = 0; alphas[7] = 255;
        }
        const loBits = (src[srcOff + 2] | (src[srcOff + 3] << 8) | (src[srcOff + 4] << 16)) >>> 0;
        const hiBits = (src[srcOff + 5] | (src[srcOff + 6] << 8) | (src[srcOff + 7] << 16)) >>> 0;
        const cOff = srcOff + 8;
        srcOff += 16;
        const pal = decodeDxtColorBlock(src, cOff, true);
        const bits = (src[cOff + 4] | (src[cOff + 5] << 8) | (src[cOff + 6] << 16) | (src[cOff + 7] << 24)) >>> 0;
        const yMax = Math.min(4, height - by * 4);
        const xMax = Math.min(4, width - bx * 4);
        for (let py = 0; py < yMax; py++) {
          const y = by * 4 + py;
          for (let px = 0; px < xMax; px++) {
            const pIdx = py * 4 + px;
            const aIdx = pIdx < 8 ? ((loBits >>> (pIdx * 3)) & 7) : ((hiBits >>> ((pIdx - 8) * 3)) & 7);
            const idx = ((bits >>> (pIdx * 2)) & 3) * 4;
            const dst = (y * width + bx * 4 + px) * 4;
            out[dst] = pal[idx]; out[dst + 1] = pal[idx + 1]; out[dst + 2] = pal[idx + 2]; out[dst + 3] = alphas[aIdx];
          }
        }
      }
    }
    return out;
  }
  const out32 = new Uint32Array(out.buffer);
  for (let by = 0; by < bh; by++) {
    const y0 = by * 4;
    const yMax = Math.min(4, height - y0);
    for (let bx = 0; bx < bw; bx++) {
      if (srcOff + 16 > src.length) return out;
      const a0 = src[srcOff], a1 = src[srcOff + 1];
      dxtAlphas32[0] = (a0 << 24) >>> 0;
      dxtAlphas32[1] = (a1 << 24) >>> 0;
      if (a0 > a1) {
        dxtAlphas32[2] = (Math.trunc((6 * a0 + a1 + 3) / 7) << 24) >>> 0;
        dxtAlphas32[3] = (Math.trunc((5 * a0 + 2 * a1 + 3) / 7) << 24) >>> 0;
        dxtAlphas32[4] = (Math.trunc((4 * a0 + 3 * a1 + 3) / 7) << 24) >>> 0;
        dxtAlphas32[5] = (Math.trunc((3 * a0 + 4 * a1 + 3) / 7) << 24) >>> 0;
        dxtAlphas32[6] = (Math.trunc((2 * a0 + 5 * a1 + 3) / 7) << 24) >>> 0;
        dxtAlphas32[7] = (Math.trunc((a0 + 6 * a1 + 3) / 7) << 24) >>> 0;
      } else {
        dxtAlphas32[2] = (Math.trunc((4 * a0 + a1 + 2) / 5) << 24) >>> 0;
        dxtAlphas32[3] = (Math.trunc((3 * a0 + 2 * a1 + 2) / 5) << 24) >>> 0;
        dxtAlphas32[4] = (Math.trunc((2 * a0 + 3 * a1 + 2) / 5) << 24) >>> 0;
        dxtAlphas32[5] = (Math.trunc((a0 + 4 * a1 + 2) / 5) << 24) >>> 0;
        dxtAlphas32[6] = 0;
        dxtAlphas32[7] = 0xff000000;
      }
      const loBits = (src[srcOff + 2] | (src[srcOff + 3] << 8) | (src[srcOff + 4] << 16)) >>> 0;
      const hiBits = (src[srcOff + 5] | (src[srcOff + 6] << 8) | (src[srcOff + 7] << 16)) >>> 0;
      const cOff = srcOff + 8;
      srcOff += 16;
      decodeDxtRgb24(src, cOff);
      const bits = (src[cOff + 4] | (src[cOff + 5] << 8) | (src[cOff + 6] << 16) | (src[cOff + 7] << 24)) >>> 0;
      const x0 = bx * 4;
      const xMax = Math.min(4, width - x0);
      if (yMax === 4 && xMax === 4) {
        let dst = y0 * width + x0;
        out32[dst] = dxtPal32[bits & 3] | dxtAlphas32[loBits & 7];
        out32[dst + 1] = dxtPal32[(bits >>> 2) & 3] | dxtAlphas32[(loBits >>> 3) & 7];
        out32[dst + 2] = dxtPal32[(bits >>> 4) & 3] | dxtAlphas32[(loBits >>> 6) & 7];
        out32[dst + 3] = dxtPal32[(bits >>> 6) & 3] | dxtAlphas32[(loBits >>> 9) & 7];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 8) & 3] | dxtAlphas32[(loBits >>> 12) & 7];
        out32[dst + 1] = dxtPal32[(bits >>> 10) & 3] | dxtAlphas32[(loBits >>> 15) & 7];
        out32[dst + 2] = dxtPal32[(bits >>> 12) & 3] | dxtAlphas32[(loBits >>> 18) & 7];
        out32[dst + 3] = dxtPal32[(bits >>> 14) & 3] | dxtAlphas32[(loBits >>> 21) & 7];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 16) & 3] | dxtAlphas32[hiBits & 7];
        out32[dst + 1] = dxtPal32[(bits >>> 18) & 3] | dxtAlphas32[(hiBits >>> 3) & 7];
        out32[dst + 2] = dxtPal32[(bits >>> 20) & 3] | dxtAlphas32[(hiBits >>> 6) & 7];
        out32[dst + 3] = dxtPal32[(bits >>> 22) & 3] | dxtAlphas32[(hiBits >>> 9) & 7];
        dst += width;
        out32[dst] = dxtPal32[(bits >>> 24) & 3] | dxtAlphas32[(hiBits >>> 12) & 7];
        out32[dst + 1] = dxtPal32[(bits >>> 26) & 3] | dxtAlphas32[(hiBits >>> 15) & 7];
        out32[dst + 2] = dxtPal32[(bits >>> 28) & 3] | dxtAlphas32[(hiBits >>> 18) & 7];
        out32[dst + 3] = dxtPal32[(bits >>> 30) & 3] | dxtAlphas32[(hiBits >>> 21) & 7];
      } else {
        for (let py = 0; py < yMax; py++) {
          const rowBase = (y0 + py) * width + x0;
          const rowBits = bits >>> (py * 8);
          const aSrc = py < 2 ? loBits : hiBits;
          const aShiftBase = (py & 1) * 12;
          for (let px = 0; px < xMax; px++) {
            out32[rowBase + px] = dxtPal32[(rowBits >>> (px * 2)) & 3] | dxtAlphas32[(aSrc >>> (aShiftBase + px * 3)) & 7];
          }
        }
      }
    }
  }
  return out;
}

export type ExtractedTex =
  | { kind: 'scene-video'; bytes: Uint8Array; mime: 'video/mp4' | 'video/webm'; width: number; height: number }
  | { kind: 'scene-image'; bytes: Uint8Array; mime: string; width: number; height: number }
  | { kind: 'scene-rgba'; rgba: Uint8ClampedArray; width: number; height: number };

/** 解析单个 `.tex` 文件（兼容 TEXV0001..0005 与 TEXB0001..0004），提取内嵌 MP4 或高清图像/RGBA 像素。 */
export function extractTexMedia(
  bytes: Uint8Array,
  shouldDecodePixels?: (width: number, height: number) => boolean,
): ExtractedTex | null {
  if (bytes.length < 32) return null;
  try {
    const r = new BinaryReader(bytes, 'tex');
    const vMagic = r.nstring(16);
    const vMatch = /^TEXV(\d{4})$/.exec(vMagic);
    if (!vMatch) return null;
    const vNum = Number(vMatch[1]);

    let format = 0;
    let flags = 0;
    let texW = 0;
    let texH = 0;
    let imgW = 0;
    let imgH = 0;
    let containerVer = 1;
    let freeImageFormat = -1;
    let isVideoMp4 = false;
    let mipW = 0;
    let mipH = 0;
    let lz4Flag = 0;
    let decompSize = 0;
    let byteCount = 0;

    // TEXV0005+ 包含 TEXI + TEXB 段；旧版 TEXV0001..0004 直接在 TEXV 后紧跟整数头
    const hasTexI = vNum >= 5 || (r.remaining >= 4 && bytes[r.pos] === 0x54 && bytes[r.pos + 1] === 0x45 && bytes[r.pos + 2] === 0x58 && bytes[r.pos + 3] === 0x49);
    if (hasTexI) {
      const iMagic = r.nstring(16);
      if (!iMagic.startsWith('TEXI')) return null;

      format = r.i32(); // 0=RGBA8888, 4=DXT5, 6=DXT3, 7=DXT1
      flags = r.i32();
      texW = r.i32();
      texH = r.i32();
      imgW = r.i32();
      imgH = r.i32();
      r.u32(); // unkInt0

      const bMagic = r.nstring(16);
      const bMatch = /^TEXB(\d{4})$/.exec(bMagic);
      if (!bMatch) return null;
      containerVer = Number(bMatch[1]);

      const imageCount = r.i32();
      if (imageCount <= 0 || imageCount > 64) return null;

      if (containerVer >= 3) freeImageFormat = r.i32();
      if (containerVer >= 4) isVideoMp4 = r.i32() === 1;

      const mipmapCount = r.i32();
      if (mipmapCount <= 0 || mipmapCount > 32) return null;

      mipW = r.i32();
      mipH = r.i32();
      if (containerVer >= 2) {
        lz4Flag = r.i32();
        decompSize = r.i32();
      }
      byteCount = r.i32();
    } else {
      format = r.i32();
      flags = r.i32();
      texW = r.i32();
      texH = r.i32();
      imgW = r.i32();
      imgH = r.i32();
      const mipmapCount = r.i32();
      if (mipmapCount <= 0 || mipmapCount > 32) return null;
      mipW = r.i32();
      mipH = r.i32();
      byteCount = r.i32();
    }
    if (byteCount <= 0 || byteCount > r.remaining || byteCount > MAX_PKG_ENTRY_BYTES) return null;

    let payload = r.bytes(byteCount);
    if (lz4Flag === 1 && decompSize > 0) {
      payload = lz4DecompressBlock(payload, decompSize);
    }

    const w = imgW > 0 && imgW <= mipW ? imgW : (mipW || texW || 0);
    const h = imgH > 0 && imgH <= mipH ? imgH : (mipH || texH || 0);

    // 1. 优先检出内嵌 MP4 或 WebM 动态视频（TEXB0003/0004，含 gifscene.pkg）
    const mp4Start = findMp4MagicOffset(payload);
    if (mp4Start >= 0 && (isVideoMp4 || (flags & 0x20) !== 0 || mp4Start === 0)) {
      return { kind: 'scene-video', bytes: payload.slice(mp4Start), mime: 'video/mp4', width: w, height: h };
    }
    const webmStart = findWebmMagicOffset(payload);
    if (webmStart >= 0 && (isVideoMp4 || (flags & 0x20) !== 0 || webmStart === 0)) {
      return { kind: 'scene-video', bytes: payload.slice(webmStart), mime: 'video/webm', width: w, height: h };
    }

    // 2. 内嵌编码图片（PNG / JPEG / WebP / GIF）
    const mime = detectImageMime(payload);
    if (mime || freeImageFormat === 2 || freeImageFormat === 13 || freeImageFormat === 35) {
      const resolvedMime = mime ?? (freeImageFormat === 2 ? 'image/jpeg' : freeImageFormat === 35 ? 'image/webp' : 'image/png');
      return { kind: 'scene-image', bytes: payload.slice(), mime: resolvedMime, width: w, height: h };
    }

    // 3. 原始 / DXT 像素格式
    if (mipW <= 0 || mipH <= 0 || mipW * mipH > MAX_TEX_IMAGE_PIXELS) return null;
    if (shouldDecodePixels && !shouldDecodePixels(w > 0 && w <= mipW ? w : mipW, h > 0 && h <= mipH ? h : mipH)) {
      return null;
    }
    let rgba: Uint8ClampedArray | null = null;
    if (format === 0 && payload.length >= mipW * mipH * 4) {
      rgba = new Uint8ClampedArray(payload.subarray(0, mipW * mipH * 4));
    } else if (format === 7) {
      rgba = decodeDxt1(payload, mipW, mipH);
    } else if (format === 6) {
      rgba = decodeDxt3(payload, mipW, mipH);
    } else if (format === 4) {
      rgba = decodeDxt5(payload, mipW, mipH);
    }
    if (!rgba) return null;
    // 若 imgW/imgH 小于 2 的幂次贴图尺寸，裁剪掉填充黑边
    if (w > 0 && h > 0 && (w < mipW || h < mipH)) {
      const cropped = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        cropped.set(rgba.subarray(y * mipW * 4, y * mipW * 4 + w * 4), y * w * 4);
      }
      return { kind: 'scene-rgba', rgba: cropped, width: w, height: h };
    }
    return { kind: 'scene-rgba', rgba, width: mipW, height: mipH };
  } catch {
    return null;
  }
}

export interface ExtractedScene {
  kind: 'scene-video' | 'scene-image';
  blob: Blob;
  mime: string;
  width: number;
  height: number;
}

/** 浏览器原生把 RGBA 像素编码成 WebP/PNG Blob（超过 3840 边长时平滑缩至 4K 内，防止大图撑爆显存）。 */
export async function encodeRgbaInBrowser(rgba: Uint8ClampedArray, width: number, height: number): Promise<Blob> {
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  const maxEdge = 3840;
  const scale = Math.min(1, maxEdge / Math.max(1, width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));

  const renderToCanvas = (srcCanvas: HTMLCanvasElement | OffscreenCanvas): HTMLCanvasElement | OffscreenCanvas => {
    if (outW === width && outH === height) return srcCanvas;
    if (typeof OffscreenCanvas !== 'undefined') {
      const dst = new OffscreenCanvas(outW, outH);
      dst.getContext('2d')?.drawImage(srcCanvas, 0, 0, outW, outH);
      return dst;
    }
    const dst = document.createElement('canvas');
    dst.width = outW;
    dst.height = outH;
    dst.getContext('2d')!.drawImage(srcCanvas, 0, 0, outW, outH);
    return dst;
  };

  if (typeof OffscreenCanvas !== 'undefined') {
    const oc = new OffscreenCanvas(width, height);
    const ctx = oc.getContext('2d');
    if (ctx) {
      ctx.putImageData(imageData, 0, 0);
      const target = renderToCanvas(oc) as OffscreenCanvas;
      try { return await target.convertToBlob({ type: 'image/webp', quality: 0.9 }); }
      catch { return await target.convertToBlob({ type: 'image/png' }); }
    }
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d')!.putImageData(imageData, 0, 0);
  const target = renderToCanvas(c) as HTMLCanvasElement;
  return await new Promise<Blob>((resolve, reject) => {
    target.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('画布编码失败'))), 'image/webp', 0.9);
  });
}

function measureRgbaQuality(rgba: Uint8ClampedArray): { alphaRatio: number; avgLuma: number } {
  let samples = 0;
  let opaque = 0;
  let lumaSum = 0;
  const step = Math.max(4, Math.floor(rgba.length / 4800) * 4);
  for (let i = 0; i + 3 < rgba.length; i += step) {
    samples++;
    if (rgba[i + 3] >= 128) {
      opaque++;
      lumaSum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    }
  }
  return {
    alphaRatio: samples ? opaque / samples : 0,
    avgLuma: opaque ? lumaSum / opaque : 0,
  };
}

/** 从 scene.pkg 内的 scene.json / model / material 解析主背景贴图路径提示，优先命中真正的主背景层。 */
function collectSceneBgHints(pkgBytes: Uint8Array, archive: PkgArchive): Set<string> {
  const hints = new Set<string>();
  const entryMap = new Map<string, PkgEntry>();
  for (const e of archive.entries) entryMap.set(e.path.toLowerCase().replace(/\\/g, '/'), e);

  const sceneEntry = archive.entries.find((e) => /(?:^|\/)[^/]*scene\.json$/i.test(e.path));
  if (!sceneEntry) return hints;
  try {
    const sj = JSON.parse(utf8.decode(readPkgEntry(pkgBytes, archive, sceneEntry)));
    const objs = Array.isArray(sj?.objects) ? sj.objects : [];
    for (const o of objs) {
      if (!o || typeof o !== 'object' || typeof o.image !== 'string') continue;
      if (o.visible === false || (typeof o.visible === 'object' && o.visible?.value === false)) continue;
      const imgPath = o.image.toLowerCase().replace(/\\/g, '/');
      if (imgPath.includes('util/') || imgPath.includes('particle/') || imgPath.includes('effects/')) continue;

      // 优先通过 model.json → material.json → textures[0] 精确拿到 .tex 路径
      const modelEntry = entryMap.get(imgPath);
      if (modelEntry) {
        try {
          const mj = JSON.parse(utf8.decode(readPkgEntry(pkgBytes, archive, modelEntry)));
          const matPath = typeof mj?.material === 'string' ? mj.material.toLowerCase().replace(/\\/g, '/') : '';
          const matEntry = matPath ? entryMap.get(matPath) : undefined;
          if (matEntry) {
            const matJ = JSON.parse(utf8.decode(readPkgEntry(pkgBytes, archive, matEntry)));
            const passes = Array.isArray(matJ?.passes) ? matJ.passes : [];
            for (const pass of passes) {
              const texs = Array.isArray(pass?.textures) ? pass.textures : [];
              for (const t of texs) {
                if (typeof t === 'string' && t) {
                  const norm = t.toLowerCase().replace(/\\/g, '/');
                  hints.add(norm.endsWith('.tex') ? norm : `materials/${norm}.tex`);
                  hints.add(`${norm}.tex`);
                }
              }
            }
          }
        } catch { /* ignore */ }
      }
      // 同时记录同名 .tex 提示
      const stem = imgPath.replace(/^models\//, '').replace(/\.json$/i, '');
      if (stem) hints.add(`materials/${stem}.tex`);
      if (hints.size >= 6) break;
    }
  } catch { /* ignore */ }
  return hints;
}

/** 从 `scene.pkg` 提取最合适的动态/高清背景媒体（内嵌 MP4 优先，其次结合 scene.json 与透明/熵质检选出真正主背景）。 */
export async function extractSceneFromPkg(
  pkgBytes: Uint8Array,
  encodeRgba: (rgba: Uint8ClampedArray, width: number, height: number) => Promise<Blob> = encodeRgbaInBrowser,
): Promise<ExtractedScene | null> {
  const archive = parsePkgIndex(pkgBytes);
  if (!archive) return null;

  // 1. 优先检查包内直接存在的 MP4/WebM 文件
  const directVideo = archive.entries
    .filter((e) => /\.(?:mp4|webm|m4v)$/i.test(e.path))
    .sort((a, b) => b.size - a.size)[0];
  if (directVideo) {
    const data = readPkgEntry(pkgBytes, archive, directVideo);
    const mime = /\.webm$/i.test(directVideo.path) ? 'video/webm' : 'video/mp4';
    return { kind: 'scene-video', blob: new Blob([data as BlobPart], { type: mime }), mime, width: 0, height: 0 };
  }

  // 2. 结合 scene.json 线索与体积扫描 .tex（过滤掉遮罩/粒子/3D模型UV/前景剪影）
  const bgHints = collectSceneBgHints(pkgBytes, archive);
  const allTex = archive.entries.filter((e) => /\.tex$/i.test(e.path));
  const texEntries = allTex
    .filter((e) => {
      const norm = e.path.toLowerCase().replace(/\\/g, '/');
      if (bgHints.has(norm)) return true;
      return !HELPER_TEX_RE.test(e.path);
    })
    .sort((a, b) => {
      const ha = bgHints.has(a.path.toLowerCase().replace(/\\/g, '/')) ? 1 : 0;
      const hb = bgHints.has(b.path.toLowerCase().replace(/\\/g, '/')) ? 1 : 0;
      return hb - ha || b.size - a.size;
    });

  let bestImage: ExtractedTex | null = null;
  let bestScore = -Infinity;

  for (const entry of texEntries.slice(0, 32)) {
    const norm = entry.path.toLowerCase().replace(/\\/g, '/');
    const isHint = bgHints.has(norm);
    const isBgNamed = /(?:^|[/\\._ -])(?:bg|back|background)(?:[/\\._ -]|$)/i.test(norm);
    const sizeScore = Math.log2(Math.max(1024, entry.size));
    const scoreFor = (w: number, h: number): number => {
      const pixels = w * h;
      const aspect = w / h;
      // 正常宽屏壁纸比例（1.25–2.6）加分；球面展开/超长条带降权
      const aspectBonus = aspect >= 1.25 && aspect <= 2.6 ? 2.5 : aspect >= 0.6 && aspect <= 1.25 ? 0.5 : -2.0;
      const pixelScore = Math.log2(Math.max(1024, Math.min(pixels, 3840 * 2160)));
      return (isHint ? 6 : 0) + (isBgNamed ? 3 : 0) + aspectBonus + sizeScore * 1.4 + pixelScore * 0.6;
    };
    const data = readPkgEntry(pkgBytes, archive, entry);
    const parsed = extractTexMedia(data, (w, h) => {
      if (w <= 0 || h <= 0) return false;
      if (allTex.length > 2 && (w < 320 || h < 240)) return false;
      return !(bestImage !== null && scoreFor(w, h) <= bestScore);
    });
    if (!parsed) continue;
    if (parsed.kind === 'scene-video') {
      return {
        kind: 'scene-video',
        blob: new Blob([parsed.bytes as BlobPart], { type: parsed.mime }),
        mime: parsed.mime,
        width: parsed.width,
        height: parsed.height,
      };
    }

    const w = parsed.width;
    const h = parsed.height;
    const pixels = w * h;
    if (w <= 0 || h <= 0) continue;
    // 多贴图场景包里过滤过小图标/1x1 占位/狭长粒子条，避免覆盖 preview 预览图
    if (allTex.length > 2 && (w < 320 || h < 240)) continue;

    // 质检 1：过滤全透明 / 半透明前景剪影 / 纯黑空白图层（防止 GreenForest/DawnOfHumanity/HonestBluescreen 抽错）
    if (parsed.kind === 'scene-rgba') {
      const q = measureRgbaQuality(parsed.rgba);
      if (q.alphaRatio < 0.65 || q.avgLuma < 5) continue;
    } else {
      // 质检 2：过滤极低信息熵纯黑/纯透明填充图（如 29KB 4K 黑底或 65KB 透明框）
      const bpp = parsed.bytes.length / Math.max(1, pixels);
      if (pixels >= 500_000 && bpp < 0.012) continue;
    }

    const score = scoreFor(w, h);

    if (score > bestScore) {
      bestScore = score;
      bestImage = parsed;
    }
  }

  if (!bestImage) return null;
  if (bestImage.kind === 'scene-image') {
    return {
      kind: 'scene-image',
      blob: new Blob([bestImage.bytes as BlobPart], { type: bestImage.mime }),
      mime: bestImage.mime,
      width: bestImage.width,
      height: bestImage.height,
    };
  }
  const blob = await encodeRgba(bestImage.rgba, bestImage.width, bestImage.height);
  return {
    kind: 'scene-image',
    blob,
    mime: blob.type || 'image/webp',
    width: Math.min(bestImage.width, 3840),
    height: bestImage.width > 3840 ? Math.round(bestImage.height * (3840 / bestImage.width)) : bestImage.height,
  };
}
