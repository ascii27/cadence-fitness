/** The app's one scale connection: Bluetooth in, weigh-ins out to store.ts. */
import { decodeText, parseResult } from "./protocol";
import { scaleBle } from "./native";
import { createScaleSession } from "./session";
import { clearScaleState, handleReading, loadScale, noteRaw, pairScale } from "./store";

async function onResult(bytes: number[]): Promise<void> {
  const now = Date.now();
  const reading = parseResult(bytes, now);
  await noteRaw(decodeText(bytes), reading ? null : "The scale sent a weigh-in Cadence couldn't read. Nothing was saved.");
  if (reading) await handleReading(reading, now);
}

export const scaleSession = createScaleSession(scaleBle, {
  onResult: (bytes) => void onResult(bytes),
  onPaired: (device) => void pairScale(device),
});

/** Listen for the scale, if there is one. Call whenever the app is in front. */
export async function resumeScale(): Promise<void> {
  const { device } = await loadScale();
  if (device) await scaleSession.start(device.id);
}

/** Disconnect and forget the scale, its user, and anything waiting for an answer. */
export async function forgetScale(): Promise<void> {
  await scaleSession.stop();
  await clearScaleState();
}
