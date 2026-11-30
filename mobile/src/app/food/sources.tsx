import { Linking, Pressable, ScrollView, Text } from "react-native";

import { Card, Eyebrow } from "@/components/ui";

const SOURCES = [
  {
    name: "USDA FoodData Central",
    url: "https://fdc.nal.usda.gov/",
    body: "U.S. Department of Agriculture, Agricultural Research Service. Foundation, SR Legacy and Branded foods. Public domain (CC0 1.0).",
  },
  {
    name: "Open Food Facts",
    url: "https://world.openfoodfacts.org/",
    body: "© Open Food Facts contributors. Available under the Open Database License (ODbL) 1.0; individual contents under the Database Contents License.",
  },
  {
    name: "日本食品標準成分表2020年版（八訂）",
    url: "https://www.mext.go.jp/a_menu/syokuhinseibun/mext_01110.html",
    body: "Standard Tables of Food Composition in Japan, Ministry of Education, Culture, Sports, Science and Technology (MEXT).",
  },
];

/** Attribution for the food databases (required by the ODbL; good manners for the rest). */
export default function FoodSourcesScreen() {
  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3">
      <Text className="text-sm text-muted">
        Food search uses these free databases. Values are per 100 g (or 100 ml) unless a serving is shown, and can contain mistakes:
        check the package when it matters. Photo and label numbers are estimates made by an AI model.
      </Text>
      {SOURCES.map((s) => (
        <Card key={s.name} className="gap-2">
          <Eyebrow>{s.name}</Eyebrow>
          <Text className="text-sm text-muted">{s.body}</Text>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(s.url)}>
            <Text className="text-sm text-ember">{s.url}</Text>
          </Pressable>
        </Card>
      ))}
    </ScrollView>
  );
}
