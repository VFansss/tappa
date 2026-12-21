import type { Entry, Point, Route, Trip } from './trips';

function reject(): never {
  throw new Error('Invalid Tappa backup');
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : reject();
}

function array(value: unknown, limit: number): unknown[] {
  return Array.isArray(value) && value.length <= limit ? value : reject();
}

function string(value: unknown, limit: number): string {
  return typeof value === 'string' && value.length <= limit ? value : reject();
}

function number(value: unknown, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value : reject();
}

function point(value: unknown): Point {
  const [lon, lat] = array(value, 2);
  return [number(lon, -180, 180), number(lat, -90, 90)];
}

function route(value: unknown): Route {
  const item = object(value);
  const line = array(item.line, 500000).map(point);
  if (line.length < 2) reject();
  return {
    line,
    via: item.via === undefined ? undefined : point(item.via),
    milestones: array(item.milestones, 1000).map((value) => {
      const marker = object(value);
      return { name: string(marker.name, 50), point: point(marker.point), fraction: number(marker.fraction, 0, 1) };
    }).sort((a, b) => a.fraction - b.fraction)
  };
}

export function parseBackup(value: unknown): { trips: Trip[]; entries: Entry[] } {
  const backup = object(value);
  if (backup.version !== 1) reject();
  return {
    trips: array(backup.trips, 10000).map((value) => {
      const trip = object(value);
      const routes = object(trip.routes);
      if (trip.direction !== 'outbound' && trip.direction !== 'return') reject();
      return {
        id: string(trip.id, 100), start: string(trip.start, 50), end: string(trip.end, 50),
        direction: trip.direction, usedAt: number(trip.usedAt, 0, 8.64e15),
        routes: { outbound: route(routes.outbound), return: route(routes.return) }
      };
    }),
    entries: array(backup.entries, 100000).map((value) => {
      const entry = object(value);
      const rating = entry.rating === null ? null : number(entry.rating, 1, 10);
      if (rating !== null && !Number.isInteger(rating)) reject();
      return {
        id: string(entry.id, 100), tripId: string(entry.tripId, 100), title: string(entry.title, 104),
        date: number(entry.date, 0, 8.64e15), rating, note: string(entry.note, 300)
      };
    })
  };
}
