import { openDB } from 'idb';
import type { Entry, Session, Trip } from './trips';

export type SavedData = { trips: Trip[]; entries: Entry[]; session: Session | null };
export interface TripStorage {
  read(): Promise<SavedData>;
  write(data: SavedData): Promise<void>;
}

let database: ReturnType<typeof openDB> | undefined;
function db() {
  return database ??= openDB('tappa', 1, {
    upgrade(db) {
      db.createObjectStore('app');
    }
  });
}

export const storage: TripStorage = {
  async read() {
    return (await (await db()).get('app', 'data')) ?? { trips: [], entries: [], session: null };
  },
  async write(data) {
    await (await db()).put('app', data, 'data');
  }
};
