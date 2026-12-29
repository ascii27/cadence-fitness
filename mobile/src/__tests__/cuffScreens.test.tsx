import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { CuffCard } from "@/components/cuff";
import { VitalsForm } from "@/components/vitals";
import { cuffBle } from "@/lib/cuff/native";
import { cuffSession, onCuffSynced } from "@/lib/cuff";
import type { CuffEvents } from "@/lib/cuff/session";
import * as native from "@/lib/healthkit/native";
import * as sync from "@/lib/healthkit/sync";
import type { HealthEntry } from "@/lib/types";

jest.mock("expo-keep-awake", () => ({ activateKeepAwakeAsync: jest.fn(async () => undefined), deactivateKeepAwake: jest.fn(async () => undefined) }));
jest.mock("@/lib/healthkit/native", () => ({ saveBloodPressure: jest.fn(async () => ({ pulseSaved: true })) }));
jest.mock("@/lib/healthkit/background", () => ({ enableBackgroundSync: jest.fn() }));
jest.mock("@/lib/healthkit/sync", () => ({ syncHealthNow: jest.fn(async () => ({ errors: [] })), connect: jest.fn(async () => true) }));
jest.mock("@/lib/queries", () => ({ useSaveVitals: () => ({ mutate: jest.fn() }), useVitalsRecent: jest.fn() }));
jest.mock("@/lib/cuff/native", () => ({
  cuffBle: {
    init: jest.fn(async () => "on"),
    scan: jest.fn(async () => undefined),
    stopScan: jest.fn(async () => undefined),
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    open: jest.fn(async () => true),
    readBattery: jest.fn(async () => 91),
    startCuff: jest.fn(async () => undefined),
    stopCuff: jest.fn(async () => undefined),
  },
}));

const events = () => (cuffBle.init as jest.Mock).mock.calls.at(-1)[0] as CuffEvents;
const save = native.saveBloodPressure as jest.Mock;
let clock = 1_800_000_000_000;

async function takeReading() {
  await fireEvent.press(screen.getByText("Measure blood pressure"));
  await act(async () => events().onDiscover({ id: "C1", name: "QardioARM" }));
  clock += 30_000;
  await act(async () => events().onPacket("C1", [0x14, 120, 0, 80, 0, 93, 0, 72, 0, 0, 0]));
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  jest.spyOn(Date, "now").mockImplementation(() => clock);
  await cuffSession.stop();
  cuffSession.clear();
});
afterEach(() => jest.restoreAllMocks());

it("saves nothing until you say so, then syncs it", async () => {
  const synced = jest.fn();
  const off = onCuffSynced(synced);
  await render(<CuffCard />);
  await takeReading();
  expect(screen.getByText("120/80")).toBeTruthy();
  expect(screen.getByText(/72 bpm/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("Save"));
  await act(async () => undefined);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ systolic: 120, diastolic: 80, pulse: 72 }));
  expect(synced).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("120/80")).toBeNull();
  expect(screen.getByText(/Saved 120\/80/)).toBeTruthy();
  off();
});

it("keeps the reading when Apple Health refuses it", async () => {
  save.mockRejectedValueOnce(new Error("Not authorized"));
  await render(<CuffCard />);
  await takeReading();
  await fireEvent.press(screen.getByText("Save"));
  await act(async () => undefined);
  expect(screen.getByText(/Not authorized/)).toBeTruthy();
  expect(screen.getByText("120/80")).toBeTruthy();
});

it("discards a reading that isn't yours", async () => {
  await render(<CuffCard />);
  await takeReading();
  await fireEvent.press(screen.getByText("Discard"));
  expect(screen.queryByText("120/80")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("doesn't inflate the cuff without somewhere to save", async () => {
  (sync.connect as jest.Mock).mockResolvedValueOnce(false);
  await render(<CuffCard />);
  await fireEvent.press(screen.getByText("Measure blood pressure"));
  expect(cuffBle.init).not.toHaveBeenCalled();
  expect(screen.getByText(/permission/)).toBeTruthy();
});

it("shows Stop while measuring", async () => {
  await render(<CuffCard />);
  await fireEvent.press(screen.getByText("Measure blood pressure"));
  await act(async () => events().onDiscover({ id: "C1", name: "QardioARM" }));
  await act(async () => events().onPacket("C1", [0x00, 150, 0, 0, 0, 0, 0]));
  expect(screen.getByText("150")).toBeTruthy();
  await fireEvent.press(screen.getByText("Stop"));
  expect(cuffBle.stopCuff).toHaveBeenCalledWith("C1");
});

it("takes three, shows the average and what's behind it, and saves once", async () => {
  await render(<CuffCard />);
  await fireEvent.press(screen.getByText("3 readings"));
  await takeReading();
  expect(screen.getByText("Reading 1 of 3 done: 120/80")).toBeTruthy();
  expect(screen.getByText(/Next one in 60 s/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Stop"));
  await act(async () => undefined);
  expect(screen.getByText(/1 of 3 readings/)).toBeTruthy();
  expect(screen.getByText("Take the other 2")).toBeTruthy();
  await fireEvent.press(screen.getByText("Save"));
  await act(async () => undefined);
  expect(save).toHaveBeenCalledTimes(1);
});

it("remembers how many readings you take", async () => {
  await AsyncStorage.clear();
  const first = await render(<CuffCard />);
  await act(async () => undefined);
  expect(screen.getByRole("button", { name: "1 reading" })).toBeSelected();
  await fireEvent.press(screen.getByText("3 readings"));
  await first.unmount();
  await render(<CuffCard />);
  await act(async () => undefined);
  expect(screen.getByRole("button", { name: "3 readings" })).toBeSelected();
});

describe("vitals form", () => {
  const entry = (systolic: number | null, diastolic: number | null, pulse: number | null) =>
    ({ weight_kg: null, systolic, diastolic, pulse, field_sources: {} }) as unknown as HealthEntry;

  it("fills in when a reading arrives, but never over what's being typed", async () => {
    await render(<VitalsForm date="2026-07-10" existing={entry(null, null, null)} unit="kg" />);
    await fireEvent.changeText(screen.getByLabelText("Pulse"), "61");
    await screen.rerender(<VitalsForm date="2026-07-10" existing={entry(120, 80, 72)} unit="kg" />);
    expect(screen.getByDisplayValue("120")).toBeTruthy();
    expect(screen.getByDisplayValue("80")).toBeTruthy();
    expect(screen.getByDisplayValue("61")).toBeTruthy();
  });
});
