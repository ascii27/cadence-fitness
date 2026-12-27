/**
 * The scale's side of react-native-ble-manager (see ../ble.ts).
 */
import { sameUuid, startBle, type BleManager } from "../ble";
import type { BleEvents, ScaleBle } from "./session";
import { BATTERY_CHAR, BATTERY_SERVICE, QARDIO_SERVICE, RESULT_CHAR, STATE_CHAR } from "./protocol";

let manager: BleManager | null = null;
let events: BleEvents | null = null;

function ble(): BleManager {
  if (!manager) throw new Error("Bluetooth hasn't started");
  return manager;
}

export const scaleBle: ScaleBle = {
  async init(next) {
    events = next;
    const m = await startBle();
    if (!manager) {
      manager = m;
      m.onDidUpdateState((e) => events?.onRadio(e.state));
      m.onDiscoverPeripheral((p) => events?.onDiscover({ id: p.id, name: p.name ?? p.advertising?.localName }));
      m.onDisconnectPeripheral((e) => events?.onDisconnect(e.peripheral));
      m.onDidUpdateValueForCharacteristic((e) => {
        if (sameUuid(e.characteristic, STATE_CHAR) && e.value.length) events?.onScaleState(e.peripheral, e.value[0]);
      });
    }
    return m.checkState();
  },
  // No service filter: the scale doesn't advertise its service.
  scan: () => ble().scan({ serviceUUIDs: [], allowDuplicates: true }),
  stopScan: () => ble().stopScan(),
  connect: (id) => ble().connect(id),
  disconnect: (id) => ble().disconnect(id),
  async open(id) {
    const info = await ble().retrieveServices(id);
    if (!info.characteristics?.some((c) => sameUuid(c.characteristic, STATE_CHAR))) return false;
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
