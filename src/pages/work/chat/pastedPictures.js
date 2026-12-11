const USABLE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// Claude refuses larger pictures in a conversation that has many of them
const MAX_EDGE_PX = 2000;
// The runner closes the connection when one prompt is larger than 40 MB
const MAX_TOTAL_CHARACTERS = 25 * 1000 * 1000;

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height);
  if (scale >= 1) return readAsDataUrl(file);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

async function readPicture(file) {
  if (!USABLE_TYPES.includes(file.type)) throw new Error('Claude can read only PNG, JPEG, GIF and WebP pictures.');
  let address;
  try {
    address = await shrink(file);
  } catch {
    throw new Error('This picture cannot be read.');
  }
  const [, mediaType, data] = address.match(/^data:([^;]+);base64,(.*)$/s);
  return { id: crypto.randomUUID(), mediaType, data };
}

/** The pictures in the clipboard. Office programs add a picture of copied text, and then only the text is wanted. */
export function findPictures(clipboard) {
  if (clipboard.getData('text/plain')) return [];
  return [...clipboard.files].filter(file => file.type.startsWith('image/'));
}

/** Returns the old and the new pictures, or throws an Error whose message can be shown to the user as it is. */
export async function addPictures(pictures, files) {
  const all = [...pictures, ...await Promise.all(files.map(readPicture))];
  if (all.reduce((sum, { data }) => sum + data.length, 0) > MAX_TOTAL_CHARACTERS) {
    throw new Error('These pictures are too large for one prompt. Send some of them in a second prompt.');
  }
  return all;
}

export const addressOfPicture = ({ mediaType, data }) => `data:${mediaType};base64,${data}`;
