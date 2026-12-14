/**
 * Zero-dependency 16-bit Grayscale PNG Encoder
 * Uses CompressionStream('deflate') when available, with an uncompressed
 * stored-block zlib DEFLATE fallback for environments without CompressionStream.
 */

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, initial = 0xffffffff): number {
  let c = initial >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % MOD;
    s2 = (s2 + s1) % MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function encodeStoredZlib(raw: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const out = new Uint8Array(2 + blockCount * 5 + raw.length + 4);
  let pos = 0;

  // Zlib header (CMF = 0x78: deflate 32K window, FLG = 0x01: FCHECK)
  out[pos++] = 0x78;
  out[pos++] = 0x01;

  for (let i = 0; i < blockCount; i++) {
    const start = i * MAX_BLOCK;
    const end = Math.min(raw.length, start + MAX_BLOCK);
    const len = end - start;
    const nlen = (~len) & 0xffff;
    const isFinal = i === blockCount - 1 ? 1 : 0;

    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;

    if (len > 0) {
      out.set(raw.subarray(start, end), pos);
      pos += len;
    }
  }

  const checksum = adler32(raw);
  out[pos++] = (checksum >>> 24) & 0xff;
  out[pos++] = (checksum >>> 16) & 0xff;
  out[pos++] = (checksum >>> 8) & 0xff;
  out[pos++] = checksum & 0xff;

  return out;
}

async function compressZlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate');
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(raw.length);
      copy.set(raw);
      void writer.write(copy).then(() => writer.close());

      const reader = cs.readable.getReader();
      const chunks: Uint8Array[] = [];
      let totalLength = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          totalLength += value.byteLength;
        }
      }
      const compressed = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        compressed.set(chunk, offset);
        offset += chunk.byteLength;
      }
      if (compressed.length >= 6) {
        return compressed;
      }
    } catch {
      // Fall back to stored zlib blocks if CompressionStream('deflate') is unsupported
    }
  }
  return encodeStoredZlib(raw);
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);

  view.setUint32(0, data.length, false);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);

  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);

  return chunk;
}

/**
 * Encodes normalized [0..1] depth values into a 16-bit grayscale PNG (colorType=0, bitDepth=16).
 */
export async function encodeGrayscale16Png(
  normalizedData: Float32Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  if (width <= 0 || height <= 0) {
    throw new Error('[Drift Export] Invalid dimensions for 16-bit PNG encoding.');
  }
  if (normalizedData.length < width * height) {
    throw new Error('[Drift Export] Depth buffer is smaller than target dimensions.');
  }

  // Build scanlines: 1 filter byte (0 = None) + width * 2 big-endian uint16 bytes per row
  const rowStride = 1 + width * 2;
  const rawScanlines = new Uint8Array(height * rowStride);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowStride;
    rawScanlines[rowOffset] = 0; // Filter type 0 (None)
    const srcRowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const v = normalizedData[srcRowOffset + x];
      const clamped = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      const u16 = Math.round(clamped * 65535);
      const byteOffset = rowOffset + 1 + x * 2;
      rawScanlines[byteOffset] = (u16 >>> 8) & 0xff;
      rawScanlines[byteOffset + 1] = u16 & 0xff;
    }
  }

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 16; // Bit depth: 16-bit
  ihdrData[9] = 0;  // Color type: 0 (Grayscale)
  ihdrData[10] = 0; // Compression method: 0
  ihdrData[11] = 0; // Filter method: 0
  ihdrData[12] = 0; // Interlace method: 0 (None)

  const ihdrChunk = makeChunk('IHDR', ihdrData);
  const compressed = await compressZlib(rawScanlines);
  const idatChunk = makeChunk('IDAT', compressed);
  const iendChunk = makeChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  png.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.length;
  png.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  png.set(idatChunk, pos);
  pos += idatChunk.length;
  png.set(iendChunk, pos);

  return png;
}
