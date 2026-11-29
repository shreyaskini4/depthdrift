/**
 * Zero-dependency GIF89a LZW encoder with a 256-color palette (6x6x6 RGB cube + 40-step grayscale).
 * Designed for short, compact Drift clips (<= 480px long edge, 15 fps, <= 8 s).
 */

const CLEAR_CODE = 256;
const EOI_CODE = 257;
const MIN_CODE_SIZE = 8;

/**
 * Builds a 256-entry RGB palette:
 * - Indices 0..215: 6x6x6 uniform RGB cube
 * - Indices 216..255: 40-step grayscale ramp (0..255)
 */
function buildPalette(): Uint8Array {
  const pal = new Uint8Array(256 * 3);
  let idx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        pal[idx++] = Math.round((r * 255) / 5);
        pal[idx++] = Math.round((g * 255) / 5);
        pal[idx++] = Math.round((b * 255) / 5);
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i * 255) / 39);
    pal[idx++] = v;
    pal[idx++] = v;
    pal[idx++] = v;
  }
  return pal;
}

/**
 * Maps an RGBA frame buffer to 8-bit palette indices in O(width * height) time.
 * Neutral grays are snapped to the 40-step grayscale ramp for smooth monochrome gradients.
 */
function quantizeFrame(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];

    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (maxC - minC <= 8) {
      const lum = (r * 77 + g * 150 + b * 29) >> 8;
      indices[i] = 216 + Math.min(39, Math.round((lum * 39) / 255));
    } else {
      const ri = Math.round((r * 5) / 255);
      const gi = Math.round((g * 5) / 255);
      const bi = Math.round((b * 5) / 255);
      indices[i] = ri * 36 + gi * 6 + bi;
    }
  }
  return indices;
}

/**
 * LZW-compresses palette indices into GIF sub-blocks.
 */
function encodeLzw(indices: Uint8Array): Uint8Array {
  const output: number[] = [];
  output.push(MIN_CODE_SIZE);

  let codeSize = MIN_CODE_SIZE + 1; // 9 bits initially
  let nextCode = EOI_CODE + 1; // 258
  const maxTableSize = 4096;

  // Flat hash table for (prefix << 8 | suffix) -> code
  const tableSize = 5003;
  const keys = new Int32Array(tableSize);
  const vals = new Int16Array(tableSize);

  const resetTable = () => {
    keys.fill(-1);
    codeSize = MIN_CODE_SIZE + 1;
    nextCode = EOI_CODE + 1;
  };

  let bitBuf = 0;
  let bitCount = 0;
  const subBlock: number[] = [];

  const flushSubBlock = () => {
    if (subBlock.length > 0) {
      output.push(subBlock.length);
      for (let i = 0; i < subBlock.length; i++) {
        output.push(subBlock[i]);
      }
      subBlock.length = 0;
    }
  };

  const writeCode = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock.push(bitBuf & 0xff);
      if (subBlock.length === 255) {
        flushSubBlock();
      }
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  resetTable();
  writeCode(CLEAR_CODE);

  if (indices.length === 0) {
    writeCode(EOI_CODE);
    if (bitCount > 0) {
      subBlock.push(bitBuf & 0xff);
    }
    flushSubBlock();
    output.push(0); // Block terminator
    return new Uint8Array(output);
  }

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    let hash = ((prefix << 4) ^ k) % tableSize;
    if (hash < 0) hash += tableSize;

    let found = -1;
    while (keys[hash] !== -1) {
      if (keys[hash] === key) {
        found = vals[hash];
        break;
      }
      hash = (hash + 1) % tableSize;
    }

    if (found !== -1) {
      prefix = found;
    } else {
      writeCode(prefix);
      if (nextCode < maxTableSize) {
        keys[hash] = key;
        vals[hash] = nextCode++;
        if (nextCode > 1 << codeSize && codeSize < 12) {
          codeSize++;
        }
      } else {
        writeCode(CLEAR_CODE);
        resetTable();
      }
      prefix = k;
    }
  }

  writeCode(prefix);
  writeCode(EOI_CODE);

  if (bitCount > 0) {
    subBlock.push(bitBuf & 0xff);
  }
  flushSubBlock();
  output.push(0); // Block terminator
  return new Uint8Array(output);
}

export class GifEncoder {
  private width: number;
  private height: number;
  private delayCs: number;
  private chunks: Uint8Array[] = [];

  constructor(width: number, height: number, fps: number = 15) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.delayCs = Math.max(2, Math.round(100 / Math.max(1, fps)));

    const palette = buildPalette();

    // Header + Logical Screen Descriptor (13 bytes)
    const header = new Uint8Array(13);
    header.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // "GIF89a"
    header[6] = this.width & 0xff;
    header[7] = (this.width >> 8) & 0xff;
    header[8] = this.height & 0xff;
    header[9] = (this.height >> 8) & 0xff;
    header[10] = 0xf7; // Global color table flag (1), color res (7), sort (0), size (7 -> 256 colors)
    header[11] = 0; // Background color index
    header[12] = 0; // Pixel aspect ratio

    // Netscape 2.0 Application Extension for infinite looping (19 bytes)
    const netscape = new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
      0x03, 0x01, 0x00, 0x00, 0x00,
    ]);

    this.chunks.push(header, palette, netscape);
  }

  public addFrame(rgba: Uint8ClampedArray): void {
    // Graphic Control Extension (8 bytes)
    const gce = new Uint8Array([
      0x21, 0xf9, 0x04,
      0x04, // Disposal method: do not dispose
      this.delayCs & 0xff,
      (this.delayCs >> 8) & 0xff,
      0x00, // Transparent color index (unused)
      0x00, // Block terminator
    ]);

    // Image Descriptor (10 bytes)
    const desc = new Uint8Array([
      0x2c, // Image separator
      0x00, 0x00, // Left
      0x00, 0x00, // Top
      this.width & 0xff,
      (this.width >> 8) & 0xff,
      this.height & 0xff,
      (this.height >> 8) & 0xff,
      0x00, // No local color table, not interlaced
    ]);

    const indices = quantizeFrame(rgba, this.width * this.height);
    const lzw = encodeLzw(indices);

    this.chunks.push(gce, desc, lzw);
  }

  public finish(): Blob {
    const trailer = new Uint8Array([0x3b]); // ';'
    const parts: BlobPart[] = [
      ...this.chunks.map((c) => c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) as ArrayBuffer),
      trailer.buffer.slice(0) as ArrayBuffer,
    ];
    return new Blob(parts, { type: 'image/gif' });
  }
}
