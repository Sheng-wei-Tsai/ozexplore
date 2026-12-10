import type { Trip } from "./notebook-store";

export async function exportTrip(trip: Trip): Promise<Blob> {
  const worker = new Worker("/handover-worker.js");
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Blob | null>) => {
        if (data instanceof Blob) resolve(data);
        else reject(new Error("Export failed"));
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error("Export worker failed"));
      worker.postMessage(trip);
    });
  } finally {
    worker.terminate();
  }
}
