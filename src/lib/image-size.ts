/**
 * Minimal image dimension reader for the formats the uploader accepts.
 * Avoids pulling a decoder (or WASM) into the Worker bundle.
 */
export interface ImageSize {
  width: number;
  height: number;
}

function png(data: Uint8Array): ImageSize | null {
  if (data.length < 24) return null;
  if (data[0] !== 0x89 || data[1] !== 0x50) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function gif(data: Uint8Array): ImageSize | null {
  if (data.length < 10) return null;
  if (data[0] !== 0x47 || data[1] !== 0x49 || data[2] !== 0x46) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

function jpeg(data: Uint8Array): ImageSize | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 8 < data.length) {
    if (data[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = data[offset + 1]!;
    const length = (data[offset + 2]! << 8) | data[offset + 3]!;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return {
        height: (data[offset + 5]! << 8) | data[offset + 6]!,
        width: (data[offset + 7]! << 8) | data[offset + 8]!,
      };
    }
    offset += 2 + length;
  }
  return null;
}

function webp(data: Uint8Array): ImageSize | null {
  if (data.length < 30) return null;
  if (
    data[0] !== 0x52 ||
    data[1] !== 0x49 ||
    data[2] !== 0x46 ||
    data[3] !== 0x46
  ) {
    return null;
  }
  const kind = String.fromCharCode(data[12]!, data[13]!, data[14]!, data[15]!);
  if (kind === "VP8X") {
    const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
    const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
    return { width, height };
  }
  if (kind === "VP8 ") {
    const width = (data[26]! | (data[27]! << 8)) & 0x3fff;
    const height = (data[28]! | (data[29]! << 8)) & 0x3fff;
    return { width, height };
  }
  if (kind === "VP8L") {
    const bits =
      data[21]! | (data[22]! << 8) | (data[23]! << 16) | (data[24]! << 24);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  return null;
}

export function imageSize(data: Uint8Array): ImageSize | null {
  return png(data) ?? gif(data) ?? jpeg(data) ?? webp(data);
}
