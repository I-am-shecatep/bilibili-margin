// Drawing an animated source into a bitmap takes a single frame (GIF, WebP, APNG or AVIF).
// Never play an author's preview as a substitute for the scene.
export async function stillScenePoster(blob?: Blob, maxEdge = Infinity): Promise<Blob | undefined> {
  if (!blob?.size) return undefined;
  if (maxEdge === Infinity && blob.type === 'image/jpeg') {
    const header = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return blob;
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.94 });
  } finally {
    bitmap.close();
  }
}
