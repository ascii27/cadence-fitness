import { Stack } from "expo-router";

import { COLORS } from "@/lib/format";

/** Health is a stack: Vitals today; a Food section can be pushed here later. */
export default function HealthLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: COLORS.ink } }} />;
}
