import { Tabs } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { View, type ColorValue } from "react-native";

import { OfflineBanner } from "@/components/bits";
import { COLORS } from "@/lib/format";
import { useAppSync } from "@/lib/useAppSync";

function icon(name: SFSymbol) {
  return function TabIcon({ color }: { color: ColorValue }) {
    return <SymbolView name={name} tintColor={color as string} size={24} />;
  };
}

export default function TabsLayout() {
  const { online, pending } = useAppSync(true);
  return (
    <View className="flex-1 bg-ink">
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: COLORS.ember,
          tabBarInactiveTintColor: COLORS.faint,
          tabBarStyle: { backgroundColor: COLORS.ink2, borderTopColor: COLORS.line },
          sceneStyle: { backgroundColor: COLORS.ink },
        }}
      >
        <Tabs.Screen name="index" options={{ title: "Today", tabBarIcon: icon("flame") }} />
        <Tabs.Screen name="history" options={{ title: "History", tabBarIcon: icon("calendar") }} />
        <Tabs.Screen name="health" options={{ title: "Health", tabBarIcon: icon("heart") }} />
        <Tabs.Screen name="library" options={{ title: "Library", tabBarIcon: icon("figure.strengthtraining.functional") }} />
        <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("gearshape") }} />
      </Tabs>
      <View className="absolute left-0 right-0 top-12" pointerEvents="none">
        <OfflineBanner online={online} pending={pending} />
      </View>
    </View>
  );
}
