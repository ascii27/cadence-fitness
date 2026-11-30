import { Stack } from "expo-router";

import { COLORS } from "@/lib/format";

/** The food add/edit flow (ASC-62), presented as a modal over the tabs. */
export default function FoodLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: true,
        headerStyle: { backgroundColor: COLORS.ink },
        headerTintColor: COLORS.text,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: COLORS.ink },
      }}
    >
      <Stack.Screen name="index" options={{ title: "Log food" }} />
      <Stack.Screen name="item" options={{ title: "Amount" }} />
      <Stack.Screen name="quick" options={{ title: "Quick add" }} />
      <Stack.Screen name="custom" options={{ title: "Create food" }} />
      <Stack.Screen name="photo" options={{ title: "Photo estimate" }} />
      <Stack.Screen name="manage" options={{ title: "Saved meals & foods" }} />
      <Stack.Screen name="meal" options={{ title: "Saved meal" }} />
      <Stack.Screen name="goals" options={{ title: "Food goals" }} />
      <Stack.Screen name="sources" options={{ title: "Food data sources" }} />
    </Stack>
  );
}
