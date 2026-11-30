import "../global.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { Text, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AuthProvider, gate, useAuth } from "@/lib/auth";
import { enableBackgroundSync } from "@/lib/healthkit/background";
import { COLORS } from "@/lib/format";

// Subscribe to HealthKit background delivery as early as possible: on a
// background launch, events queued natively are delivered once this runs.
void enableBackgroundSync();

function RootNavigator() {
  const { status, user } = useAuth();
  const where = gate(status, user);

  if (where === "loading") {
    return (
      <View className="flex-1 items-center justify-center bg-ink">
        <Text className="text-[11px] uppercase tracking-widest text-faint">Cadence</Text>
      </View>
    );
  }

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: COLORS.ink } }}>
      <Stack.Protected guard={where === "sign-in"}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={where === "onboarding"}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={where === "app"}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="log" options={{ presentation: "modal" }} />
        <Stack.Screen name="food" options={{ presentation: "modal" }} />
        <Stack.Screen
          name="goals"
          options={{
            headerShown: true,
            title: "Goals",
            headerStyle: { backgroundColor: COLORS.ink },
            headerTintColor: COLORS.text,
          }}
        />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } }),
  );
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StatusBar style="light" />
          <RootNavigator />
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
