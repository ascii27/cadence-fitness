/**
 * The cuff's side of react-native-ble-manager (see ../ble.ts).
 */
import { sameUuid, startBle, type BleManager } from "../ble";
import { BATTERY_CHAR, BATTERY_SERVICE } from "../scale/protocol";
import { BP_SERVICE, CONTROL_CHAR, MEASUREMENT_CHAR, START, STOP } from "./protocol";
import type { CuffBle, CuffEvents } from "./session";

let manager: BleManager | null = null;
let events: CuffEvents | null = null;

function ble(): BleManager {
  if (!manager) throw new Error("Bluetooth hasn't started");
  return manager;
}

export const cuffBle: CuffBle = {
  async init(next) {
    events = next;
    const m = await startBle();
    if (!manager) {
      manager = m;
      m.onDidUpdateState((e) => events?.onRadio(e.state));
      m.onDiscoverPeripheral((p) => events?.onDiscover({ id: p.id, name: p.name ?? p.advertising?.localName }));
      m.onDisconnectPeripheral((e) => events?.onDisconnect(e.peripheral));
      m.onDidUpdateValueForCharacteristic((e) => {
        if (sameUuid(e.characteristic, MEASUREMENT_CHAR)) events?.onPacket(e.peripheral, e.value);
      });
    }
    return m.checkState();
  },
  // Matched by name, like the scale, rather than relying on what it advertises.
  scan: () => ble().scan({ serviceUUIDs: [], allowDuplicates: true }),
  stopScan: () => ble().stopScan(),
  connect: (id) => ble().connect(id),
  disconnect: (id) => ble().disconnect(id),
  async open(id) {
    const { characteristics = [] } = await ble().retrieveServices(id);
    const has = (uuid: string) => characteristics.some((c) => sameUuid(c.characteristic, uuid));
    if (!has(MEASUREMENT_CHAR) || !has(CONTROL_CHAR)) return false;
    await ble().startNotification(id, BP_SERVICE, MEASUREMENT_CHAR);
    return true;
  },
  async readBattery(id) {
    return (await ble().read(id, BATTERY_SERVICE, BATTERY_CHAR))[0] ?? null;
  },
  startCuff: (id) => ble().write(id, BP_SERVICE, CONTROL_CHAR, START),
  stopCuff: (id) => ble().write(id, BP_SERVICE, CONTROL_CHAR, STOP),
};
