import { openBook, type Trip } from "./notebook-store";
import { tripHandover } from "./trip-handover";

self.onmessage = async ({ data }: MessageEvent<Trip>) => {
  try {
    const db = await openBook();
    try {
      self.postMessage(await tripHandover(db, data));
    } finally {
      db.close();
    }
  } catch {
    self.postMessage(null);
  }
};
