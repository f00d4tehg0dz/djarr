import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { setAudioModeAsync } from "expo-audio";
import { useEffect } from "react";
import { colors } from "../src/theme";

export default function Layout() {
  useEffect(() => {
    // Radio keeps playing with the screen off and the phone on silent.
    void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" });
  }, []);
  return (
    <>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.bg },
          headerTintColor: colors.text,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="index" options={{ title: "djarr" }} />
        <Stack.Screen name="add" options={{ title: "Add a station", presentation: "modal" }} />
        <Stack.Screen name="scan" options={{ title: "Scan QR code", presentation: "modal" }} />
        <Stack.Screen name="station/[id]" options={{ title: "" }} />
      </Stack>
    </>
  );
}
