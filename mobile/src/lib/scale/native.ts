/**
 * Thin wrapper over react-native-ble-manager. Loaded on first use, so an
 * account without a scale never starts Bluetooth or sees its permission prompt.
 */
import type { BleEvents, ScaleBle } from "./session";
import { BATTERY_CHAR, BATTERY_SERVICE, QARDIO_SERVICE, RESULT_CHAR, STATE_CHAR } from "./protocol";

type Manager = (typeof import("react-native-ble-manager"))["default"];

let manager: Manager | null = null;
let events: BleEvents | null = null;

function ble(): Manager {
  if (!manager) throw new Error("Bluetooth hasn't started");
  return manager;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const scaleBle: ScaleBle = {
  async init(next) {
    events = next;
    if (!manager) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const m = (require("react-native-ble-manager") as { default: Manager }).default;
      // Quiet logs: payloads are health data. One discovery pass is enough for this scale.
      await m.start({ showAlert: false, logLevel: "none", discoverIncludedServices: false });
      m.onDidUpdateState((e) => events?.onRadio(e.state));
      m.onDiscoverPeripheral((p) => events?.onDiscover({ id: p.id, name: p.name ?? p.advertising?.localName }));
      m.onDisconnectPeripheral((e) => events?.onDisconnect(e.peripheral));
      m.onDidUpdateValueForCharacteristic((e) => {
        if (same(e.characteristic, STATE_CHAR) && e.value.length) events?.onScaleState(e.peripheral, e.value[0]);
      });
      manager = m;
    }
    return manager.checkState();
  },
  // No service filter: the scale doesn't advertise its service.
  scan: () => ble().scan({ serviceUUIDs: [], allowDuplicates: true }),
  stopScan: () => ble().stopScan(),
  connect: (id) => ble().connect(id),
  disconnect: (id) => ble().disconnect(id),
  async open(id) {
    const info = await ble().retrieveServices(id);
    if (!info.characteristics?.some((c) => same(c.characteristic, STATE_CHAR))) return false;
    await ble().startNotification(id, QARDIO_SERVICE, STATE_CHAR);
    return true;
  },
  async readState(id) {
    return (await ble().read(id, QARDIO_SERVICE, STATE_CHAR))[0] ?? 0;
  },
  readResult: (id) => ble().read(id, QARDIO_SERVICE, RESULT_CHAR),
  async readBattery(id) {
    return (await ble().read(id, BATTERY_SERVICE, BATTERY_CHAR))[0] ?? null;
  },
};
