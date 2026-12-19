// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Minimal image type and dimension reader for the formats the uploader
 * accepts. Avoids pulling a decoder (or WASM) into the Worker bundle.
 */
export interface ImageSize {
  width: number;
  height: number;
}

export const RASTER_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] as const;

export type RasterImageType = (typeof RASTER_IMAGE_TYPES)[number];

const RASTER_TYPES: ReadonlySet<string> = new Set(RASTER_IMAGE_TYPES);

export function isRasterImageType(type: string): type is RasterImageType {
  return RASTER_TYPES.has(type);
}

function startsWith(
  data: Uint8Array,
  bytes: readonly number[],
  at = 0,
): boolean {
  if (data.length < at + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (data[at + i] !== bytes[i]) return false;
  }
  return true;
}

function ascii(data: Uint8Array, at: number, length: number): string {
  if (data.length < at + length) return "";
  let value = "";
  for (let i = 0; i < length; i++) value += String.fromCharCode(data[at + i]!);
  return value;
}

function validDimensions(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function png(data: Uint8Array): ImageSize | null {
  if (data.length < 24 || !startsWith(data, PNG_SIGNATURE)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return validDimensions(view.getUint32(16), view.getUint32(20));
}

function gif(data: Uint8Array): ImageSize | null {
  if (data.length < 10) return null;
  const signature = ascii(data, 0, 6);
  if (signature !== "GIF87a" && signature !== "GIF89a") return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return validDimensions(view.getUint16(6, true), view.getUint16(8, true));
}

function jpeg(data: Uint8Array): ImageSize | null {
  if (
    data.length < 4 ||
    data[0] !== 0xff ||
    data[1] !== 0xd8 ||
    data[2] !== 0xff
  ) {
    return null;
  }
  let offset = 2;
  while (offset + 8 < data.length) {
    if (data[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = data[offset + 1]!;
    if (marker === 0xff) {
      // Fill bytes before a marker.
      offset++;
      continue;
    }
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      offset += 2;
      continue;
    }
    const length = (data[offset + 2]! << 8) | data[offset + 3]!;
    if (length < 2) return null;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (offset + 8 >= data.length) return null;
      return validDimensions(
        (data[offset + 7]! << 8) | data[offset + 8]!,
        (data[offset + 5]! << 8) | data[offset + 6]!,
      );
    }
    offset += 2 + length;
  }
  return null;
}

function webp(data: Uint8Array): ImageSize | null {
  if (data.length < 30) return null;
  if (ascii(data, 0, 4) !== "RIFF" || ascii(data, 8, 4) !== "WEBP") {
    return null;
  }
  const kind = ascii(data, 12, 4);
  if (kind === "VP8X") {
    const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
    const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
    return validDimensions(width, height);
  }
  if (kind === "VP8 ") {
    const width = (data[26]! | (data[27]! << 8)) & 0x3fff;
    const height = (data[28]! | (data[29]! << 8)) & 0x3fff;
    return validDimensions(width, height);
  }
  if (kind === "VP8L") {
    const bits =
      data[21]! | (data[22]! << 8) | (data[23]! << 16) | (data[24]! << 24);
    return validDimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  return null;
}

/** AVIF is recognised by the ISO-BMFF `ftyp` box brands. */
function avif(data: Uint8Array): boolean {
  if (data.length < 16 || ascii(data, 4, 4) !== "ftyp") return false;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const boxSize = view.getUint32(0);
  if (boxSize < 16 || boxSize > data.length) return false;
  for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
    const brand = ascii(data, offset, 4);
    if (brand === "avif" || brand === "avis") return true;
  }
  return false;
}

/** Detects the real image type from magic bytes, never from client metadata. */
export function detectImageType(data: Uint8Array): RasterImageType | null {
  if (png(data) != null) return "image/png";
  if (jpeg(data) != null) return "image/jpeg";
  if (gif(data) != null) return "image/gif";
  if (webp(data) != null) return "image/webp";
  if (avif(data)) return "image/avif";
  return null;
}

export function imageSize(data: Uint8Array): ImageSize | null {
  return png(data) ?? gif(data) ?? jpeg(data) ?? webp(data);
}
