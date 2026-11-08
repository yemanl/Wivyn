import { IMAGE_LIMITS, type MessageImage } from '@wivyn/accord';

/** An image waiting in the composer to go with the next message. */
export type DraftImage = MessageImage & { readonly id: string; readonly name: string };

type MediaType = MessageImage['mediaType'];
const TAKEN: readonly string[] = IMAGE_LIMITS.types;
/** JPEG qualities tried in turn before an image is made smaller. */
const QUALITIES = [0.85, 0.7, 0.55];

/** `width` × `height` scaled down to fit `side` a side, never up. */
export function fitWithin(width: number, height: number, side: number = IMAGE_LIMITS.side) {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether the owner dropped or pasted something that may be an image. */
export const isImage = (file: Blob & { name?: string }) =>
  Boolean(file.type?.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(file.name ?? ''));

/** The characters of base64 `bytes` bytes take. */
export const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

function base64Of(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const encode = (canvas: OffscreenCanvas, type: MediaType, quality?: number) => canvas.convertToBlob({ type, ...(quality === undefined ? {} : { quality }) });

/**
 * A pasted or dropped image as a model takes it: kept as it is when its format is taken inline, it fits `side` and its
 * base64 fits `bytes`, so a GIF keeps moving. Otherwise drawn again within `side`: PNG while it fits, else JPEG at
 * falling qualities, then 3/4 the size at a time. Undefined for a file the window cannot read as an image.
 */
export async function prepareImage(file: File): Promise<DraftImage | undefined> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { return undefined; }
  try {
    const id = crypto.randomUUID();
    const name = file.name || 'image';
    let mediaType = file.type;
    if (!mediaType && file.name) {
      if (/\.png$/i.test(file.name)) mediaType = 'image/png';
      else if (/\.jpe?g$/i.test(file.name)) mediaType = 'image/jpeg';
      else if (/\.webp$/i.test(file.name)) mediaType = 'image/webp';
      else if (/\.gif$/i.test(file.name)) mediaType = 'image/gif';
    }
    const fits = bitmap.width <= IMAGE_LIMITS.side && bitmap.height <= IMAGE_LIMITS.side;
    if (TAKEN.includes(mediaType) && fits && base64Length(file.size) <= IMAGE_LIMITS.bytes) {
      return { id, name, mediaType: mediaType as MediaType, data: await base64Of(file) };
    }
    let size = fitWithin(bitmap.width, bitmap.height);
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = new OffscreenCanvas(size.width, size.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, size.width, size.height);
      const tries: [MediaType, number?][] = [...(mediaType === 'image/jpeg' ? [] : [['image/png'] as [MediaType]]), ...QUALITIES.map(quality => ['image/jpeg', quality] as [MediaType, number])];
      for (const [type, quality] of tries) {
        const blob = await encode(canvas, type, quality);
        if (base64Length(blob.size) <= IMAGE_LIMITS.bytes) return { id, name, mediaType: type, data: await base64Of(blob) };
      }
      size = fitWithin(size.width, size.height, Math.floor(Math.max(size.width, size.height) * 0.75));
    }
    return undefined;
  } finally { bitmap.close(); }
}
