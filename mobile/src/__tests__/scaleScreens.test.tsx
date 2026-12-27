import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { ScalePrompt } from "@/components/scale";
import { VitalsForm } from "@/components/vitals";
import * as native from "@/lib/healthkit/native";
import { clearScaleState, handleReading, pairScale } from "@/lib/scale/store";
import type { HealthEntry } from "@/lib/types";

jest.mock("@/lib/healthkit/native", () => ({ saveBodyMeasurements: jest.fn(async () => undefined) }));
jest.mock("@/lib/healthkit/background", () => ({ enableBackgroundSync: jest.fn() }));
jest.mock("@/lib/healthkit/sync", () => ({ syncHealthNow: jest.fn(async () => ({ errors: [] })), connect: jest.fn() }));
jest.mock("@/lib/queries", () => ({ useSaveVitals: () => ({ mutate: jest.fn() }), useVitalsRecent: jest.fn() }));

const entry = (weight_kg: number | null) => ({ weight_kg, field_sources: {} }) as unknown as HealthEntry;

describe("weight on the Health tab", () => {
  it("fills in when a weigh-in arrives while the tab is open", async () => {
    await render(<VitalsForm date="2026-07-10" existing={entry(null)} unit="kg" />);
    await screen.rerender(<VitalsForm date="2026-07-10" existing={entry(80.4)} unit="kg" />);
    expect(screen.getByDisplayValue("80.4")).toBeTruthy();
  });

  it("never replaces what's being typed", async () => {
    await render(<VitalsForm date="2026-07-10" existing={entry(81)} unit="kg" />);
    await fireEvent.changeText(screen.getByDisplayValue("81"), "79");
    await screen.rerender(<VitalsForm date="2026-07-10" existing={entry(80.4)} unit="kg" />);
    expect(screen.getByDisplayValue("79")).toBeTruthy();
  });
});

it("asks whose weigh-in it is, in the user's units, and saves on yes", async () => {
  await AsyncStorage.clear();
  await clearScaleState();
  await pairScale({ id: "P1", name: "QardioBase2" });
  await render(<ScalePrompt unit="lb" />);
  expect(screen.queryByText("New weigh-in")).toBeNull();
  await act(async () => {
    await handleReading({ id: "A", weightKg: 80, bodyFatPct: 25, userId: "1", userName: "Mike", at: Date.now() });
  });
  expect(screen.getByText(/176\.4 lb · 25% body fat/)).toBeTruthy();
  expect(screen.getByText(/recognised Mike/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Yes, that's me"));
  await act(async () => undefined);
  expect(native.saveBodyMeasurements).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("New weigh-in")).toBeNull();
});
