/**
 * The one react-native-ble-manager instance, shared by the scale and the cuff.
 * Loaded on first use, so an account with neither never starts Bluetooth or
 * sees its permission prompt.
 */
export type BleManager = (typeof import("react-native-ble-manager"))["default"];

let starting: Promise<BleManager> | null = null;

export function startBle(): Promise<BleManager> {
  starting ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = (require("react-native-ble-manager") as { default: BleManager }).default;
    // Quiet logs: payloads are health data. One discovery pass is enough for these devices.
    await m.start({ showAlert: false, logLevel: "none", discoverIncludedServices: false });
    return m;
  })().catch((e) => {
    starting = null;
    throw e;
  });
  return starting;
}

export const sameUuid = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
