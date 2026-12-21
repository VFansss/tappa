import type { Point } from './trips';

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
export const MAP_CACHE = 'tappa-map-v1';
const TILE_LIMIT = 3000;
const BYTE_LIMIT = 50_000_000;
class MapBudgetReached extends Error {}

function mercator([lon, lat]: Point, count: number) {
  const angle = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
  return [(lon + 180) / 360 * count, (1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2 * count];
}

function corridor(lines: Point[][], template: string, from: number, to: number) {
  const urls = new Set<string>();
  for (let z = from; z <= to; z++) {
    const count = 2 ** z;
    for (const line of lines) {
      let a = mercator(line[0], count);
      for (const point of line.slice(1)) {
        const b = mercator(point, count);
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2));
        for (let step = 0; step <= steps; step++) {
          const x = Math.floor(a[0] + dx * step / steps);
          const y = Math.floor(a[1] + dy * step / steps);
          for (let i = x - 1; i <= x + 1; i++) {
            for (let j = Math.max(0, y - 1); j <= Math.min(count - 1, y + 1); j++) {
              urls.add(template.replace('{z}', String(z))
                .replace('{x}', String((i + count) % count)).replace('{y}', String(j)));
            }
          }
          if (urls.size > TILE_LIMIT) return urls;
        }
        a = b;
      }
    }
  }
  return urls;
}

export async function downloadMap(lines: Point[][], progress: (done: number, total: number) => void) {
  const cache = await caches.open(MAP_CACHE);
  let bytes = 0;
  const download = async (url: string) => {
    const existing = await cache.match(url);
    const response = existing ?? await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('Map resource unavailable');
    const blob = await response.clone().blob();
    bytes += blob.size;
    if (bytes > BYTE_LIMIT) throw new MapBudgetReached();
    if (!existing) await cache.put(url, response.clone());
    return response;
  };
  const style = await (await download(MAP_STYLE)).json();
  const sourceUrls = [MAP_STYLE];
  const tileJsonUrl = style.sources.openmaptiles.url as string;
  const tileJson = await (await download(tileJsonUrl)).json();
  sourceUrls.push(tileJsonUrl);
  const template = tileJson.tiles[0] as string;
  const raster = corridor(lines, style.sources.ne2_shaded.tiles[0], 0, 6);
  let zoom = 13;
  let tiles = corridor(lines, template, 0, zoom);
  while (tiles.size + raster.size > TILE_LIMIT && zoom > 0) {
    tiles = corridor(lines, template, 0, --zoom);
  }

  const assets = ['.json', '.png', '@2x.json', '@2x.png'].map((suffix) => style.sprite + suffix);
  const fonts = new Set<string>();
  for (const layer of style.layers) {
    const font = layer.layout?.['text-font'];
    if (Array.isArray(font) && font.every((name) => typeof name === 'string')) fonts.add(font.join(','));
  }
  for (const font of fonts) {
    for (const range of ['0-255', '256-511']) {
      assets.push(style.glyphs.replace('{fontstack}', encodeURIComponent(font)).replace('{range}', range));
    }
  }
  const total = assets.length + raster.size + tiles.size;
  let done = 0;
  const saved = [...sourceUrls];
  async function downloadGroup(queue: string[]) {
    let index = 0;
    let failure: unknown;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (!failure && index < queue.length) {
        const url = queue[index++];
        try {
          await download(url);
          progress(++done, total);
        } catch (error) {
          failure = error;
        }
      }
    }));
    if (failure) throw failure;
    saved.push(...queue);
  }
  progress(0, total);
  await downloadGroup([...assets, ...raster]);
  for (let level = 0; level <= zoom; level++) {
    try {
      await downloadGroup([...corridor(lines, template, level, level)]);
    } catch (error) {
      if (!(error instanceof MapBudgetReached) || level === 0) throw error;
      return { zoom: level - 1, urls: saved };
    }
  }
  return { zoom, urls: saved };
}

export async function hasMap(urls: string[]) {
  if (!globalThis.caches) return false;
  const cache = await caches.open(MAP_CACHE);
  const keys = new Set((await cache.keys()).map((request) => request.url));
  return urls.every((url) => keys.has(url));
}
