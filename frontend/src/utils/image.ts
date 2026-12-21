/** Copy an image to the clipboard (as PNG, the format every browser accepts for images). */
export async function copyImageToClipboard(url: string): Promise<void> {
  const blob = await (await fetch(url)).blob();
  let png = blob;
  if (blob.type !== 'image/png') {
    // convert to PNG through a canvas
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    png = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('convert failed'))), 'image/png'));
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/** Save an image to the computer. */
export async function downloadImage(url: string, name: string): Promise<void> {
  const blob = await (await fetch(url)).blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href; a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/** "/uploads/desc_12_ab34.png" → "desc_12_ab34.png" */
export const fileNameOf = (url: string) => decodeURIComponent(url.split('?')[0].split('/').pop() || 'image.png');
