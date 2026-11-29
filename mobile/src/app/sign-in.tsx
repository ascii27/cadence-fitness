import * as AppleAuthentication from "expo-apple-authentication";
import { useState } from "react";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, ErrorText } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { DEV_LOGIN_ENABLED } from "@/lib/config";

export default function SignInScreen() {
  const { signInWithApple, devLogin } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code !== "ERR_REQUEST_CANCELED") setError(e instanceof Error ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView className="flex-1 bg-ink px-6">
      <View className="flex-1 justify-center">
        <View className="flex-row items-baseline gap-2">
          <Text className="text-5xl font-bold text-text">Cadence</Text>
          <View className="h-3 w-3 rounded-full bg-ember" />
        </View>
        <Text className="mt-3 text-lg text-muted">A routine that adapts to you — runs, strength and recovery, synced with Apple Health.</Text>
      </View>
      <View className="gap-3 pb-6">
        {error && <ErrorText>{error}</ErrorText>}
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
          cornerRadius={28}
          style={{ height: 56, opacity: busy ? 0.6 : 1 }}
          onPress={() => !busy && run(signInWithApple)}
        />
        {DEV_LOGIN_ENABLED && (
          <View className="flex-row gap-2">
            <Button title="Dev: owner" variant="secondary" className="flex-1" disabled={busy} onPress={() => run(() => devLogin(false))} />
            <Button title="Dev: new user" variant="secondary" className="flex-1" disabled={busy} onPress={() => run(() => devLogin(true))} />
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}
