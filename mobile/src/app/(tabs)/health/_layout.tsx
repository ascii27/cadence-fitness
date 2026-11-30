import { Stack } from "expo-router";

import { COLORS } from "@/lib/format";

/** Health is a stack: Vitals and the Food log (ASC-62), toggled on its index screen. */
export default function HealthLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: COLORS.ink } }} />;
}
