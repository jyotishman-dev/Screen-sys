// User-uploaded background images, kept in IndexedDB on this device only —
// never uploaded. (localStorage would be too small: a few MB in total, and
// it'd have to hold images as base64 strings.) Each image is downscaled on
// the way in, since nothing bigger than the 1920x1080 render canvas (plus
// some headroom) ever gets drawn.

const DB_NAME = "screensy-images";
const STORE = "images";
const MAX_DIMENSION = 2560;
export const MAX_IMAGES = 12;

interface StoredImage {
  id: string;
  blob: Blob;
  createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

// Object URLs are created once per image and reused for the whole session.
const urlCache = new Map<string, string>();

function urlFor(image: StoredImage): string {
  let url = urlCache.get(image.id);
  if (!url) {
    url = URL.createObjectURL(image.blob);
    urlCache.set(image.id, url);
  }
  return url;
}

/** Downscales (if needed) and re-encodes as JPEG, then stores it. */
export async function addImage(file: File): Promise<{ id: string; url: string }> {
  if (!file.type.startsWith("image/")) throw new Error("That file isn't an image.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Couldn't read that image.");
  });
  const ratio = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't process that image."))), "image/jpeg", 0.9)
  );

  const image: StoredImage = { id: crypto.randomUUID(), blob, createdAt: Date.now() };
  await run("readwrite", (store) => store.put(image));

  // Keep only the newest MAX_IMAGES.
  const all = await listImages();
  await Promise.all(all.slice(MAX_IMAGES).map((old) => deleteImage(old.id)));

  return { id: image.id, url: urlFor(image) };
}

/** Newest first. */
export async function listImages(): Promise<{ id: string; url: string }[]> {
  if (typeof indexedDB === "undefined") return [];
  const all = await run<StoredImage[]>("readonly", (store) => store.getAll()).catch(() => []);
  return all.sort((a, b) => b.createdAt - a.createdAt).map((img) => ({ id: img.id, url: urlFor(img) }));
}

/** Object URL for one stored image, or null if it's gone. */
export async function getImageUrl(id: string): Promise<string | null> {
  const cached = urlCache.get(id);
  if (cached) return cached;
  if (typeof indexedDB === "undefined") return null;
  const image = await run<StoredImage | undefined>("readonly", (store) => store.get(id)).catch(() => undefined);
  return image ? urlFor(image) : null;
}

export async function deleteImage(id: string): Promise<void> {
  await run("readwrite", (store) => store.delete(id));
  const url = urlCache.get(id);
  if (url) URL.revokeObjectURL(url);
  urlCache.delete(id);
}
