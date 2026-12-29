/** The longest side of a stored member photo; plenty for a face, small enough for a list. */
const MAX_SIDE = 1024;

/**
 * Redraw a picked file or a camera frame as a JPEG of at most {@link MAX_SIDE} pixels
 * a side, so a phone photo of any size can be uploaded. `square` keeps the middle of
 * the frame. Rejects when the browser cannot read the picture.
 */
export async function preparePhoto(source: Blob | HTMLVideoElement, square = false): Promise<Blob> {
  const image = source instanceof Blob ? await createImageBitmap(source) : source;
  const width = 'videoWidth' in image ? image.videoWidth : image.width;
  const height = 'videoHeight' in image ? image.videoHeight : image.height;
  const cropWidth = square ? Math.min(width, height) : width;
  const cropHeight = square ? cropWidth : height;
  const scale = Math.min(1, MAX_SIDE / Math.max(cropWidth, cropHeight));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cropWidth * scale);
  canvas.height = Math.round(cropHeight * scale);
  const context = canvas.getContext('2d');
  if (!context || !canvas.width || !canvas.height) throw new Error('The picture cannot be drawn');
  // JPEG has no transparency: without this a see-through PNG turns black.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    image,
    (width - cropWidth) / 2,
    (height - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The picture cannot be saved'))),
      'image/jpeg',
      0.85,
    );
  });
}
