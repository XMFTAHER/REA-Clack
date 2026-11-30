import type { BingoAnimationsData, BingoAssets, BingoAtlasData, BingoRigData } from "./types";

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load Bingo asset ${url}: ${res.status}`);
  }
  return (await res.json()) as T;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode Bingo atlas image ${url}`));
    img.src = url;
  });
}

let cachedPromise: Promise<BingoAssets> | null = null;

/**
 * Loads all local offline Bingo assets (rig, atlas metadata, animation clips, and texture atlas).
 * Results are memoized across calls.
 */
export function loadBingoAssets(basePath = "/assets/bingo"): Promise<BingoAssets> {
  if (!cachedPromise) {
    cachedPromise = Promise.all([
      fetchJson<BingoRigData>(`${basePath}/bingo.rig.json`),
      fetchJson<BingoAtlasData>(`${basePath}/bingo_atlas.json`),
      fetchJson<BingoAnimationsData>(`${basePath}/bingo.animations.json`),
      loadImage(`${basePath}/bingo_atlas.png`),
    ]).then(([rig, atlas, animations, image]) => ({
      rig,
      atlas,
      animations,
      image,
    }));
  }
  return cachedPromise;
}

export function resetBingoAssetCache(): void {
  cachedPromise = null;
}
