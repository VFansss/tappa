export type Point = [longitude: number, latitude: number];
export type Direction = 'outbound' | 'return';
export type Milestone = { name: string; point: Point; fraction: number };
export type Route = { line: Point[]; milestones: Milestone[]; via?: Point };
export type Trip = {
  id: string;
  start: string;
  end: string;
  routes: Record<Direction, Route>;
  direction: Direction;
  usedAt: number;
  offline?: { zoom: number; urls: string[] };
};
export type Session = { tripId: string; direction: Direction; progress: number; started: number; manualPoint?: Point };
export type Entry = {
  id: string; tripId: string; title: string; date: number; rating: number | null; note: string;
};

export function title(trip: Trip, direction: Direction) {
  return direction === 'outbound'
    ? `${trip.start} → ${trip.end}`
    : `${trip.end} → ${trip.start}`;
}

export function routeMetrics(line: Point[]) {
  const scale = 111320 * Math.cos((line[0][1] * Math.PI) / 180);
  const lengths = [0];
  for (let index = 1; index < line.length; index++) {
    lengths.push(lengths[index - 1] + Math.hypot(
      (line[index][0] - line[index - 1][0]) * scale,
      (line[index][1] - line[index - 1][1]) * 111320
    ));
  }
  return { line, scale, lengths };
}

export function locate(metrics: ReturnType<typeof routeMetrics>, point: Point, previous?: number) {
  const { line, scale, lengths } = metrics;
  const total = lengths[lengths.length - 1];
  let best = { fraction: 0, distance: Infinity, score: Infinity, point: line[0] };
  for (let index = 1; index < line.length; index++) {
    const length = lengths[index] - lengths[index - 1];
    if (!length) continue;
    const a = line[index - 1];
    const dx = (line[index][0] - a[0]) * scale;
    const dy = (line[index][1] - a[1]) * 111320;
    const px = (point[0] - a[0]) * scale;
    const py = (point[1] - a[1]) * 111320;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (length * length)));
    const distance = Math.hypot(px - t * dx, py - t * dy);
    const fraction = (lengths[index - 1] + t * length) / total;
    // At crossings, prefer the nearby section of the current route.
    const score = distance + (previous === undefined ? 0 : Math.min(80, Math.abs(fraction - previous) * 160));
    if (score < best.score) best = {
      fraction, distance, score,
      point: [a[0] + (line[index][0] - a[0]) * t, a[1] + (line[index][1] - a[1]) * t]
    };
  }
  return best;
}

let nextRequest = 0;
export async function drivingRoute(points: Point[]): Promise<Route> {
  const now = Date.now();
  const delay = Math.max(0, nextRequest - now);
  nextRequest = now + delay + 1100;
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  const path = points.map((point) => point.join(',')).join(';');
  const res = await fetch(
    `https://routing.openstreetmap.de/routed-car/route/v1/driving/${path}?overview=full&geometries=geojson&radiuses=${points.map(() => 1000).join(';')}`,
    { signal: AbortSignal.timeout(15000) }
  );
  if (!res.ok) throw new Error('Route unavailable');
  const data = await res.json();
  const line = data.routes?.[0]?.geometry?.coordinates as Point[] | undefined;
  if (!line || line.length < 2 || !routeMetrics(line).lengths.at(-1)) {
    throw new Error('Route not found');
  }
  return { line, milestones: [], via: points.length === 3 ? points[1] : undefined };
}
