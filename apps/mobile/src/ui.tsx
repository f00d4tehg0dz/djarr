import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { colors } from "./theme";

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Label({ children }: { children: ReactNode }) {
  return <Text style={s.label}>{children}</Text>;
}

export function Button(props: { title: string; onPress: () => void; primary?: boolean; disabled?: boolean; style?: ViewStyle }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.disabled}
      style={({ pressed }) => [s.button, props.primary && s.primary, (pressed || props.disabled) && { opacity: 0.6 }, props.style]}
    >
      <Text style={[s.buttonText, props.primary && { color: colors.accentInk }]}>{props.title}</Text>
    </Pressable>
  );
}

export function Field(props: TextInputProps) {
  return <TextInput placeholderTextColor={colors.muted} {...props} style={[s.input, props.style]} />;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 20, paddingBottom: 60 },
  h1: { color: colors.text, fontSize: 28, fontWeight: "700" },
  muted: { color: colors.muted },
  text: { color: colors.text, fontSize: 16 },
  big: { color: colors.text, fontSize: 20, fontWeight: "650" as "600", marginTop: 4 },
  card: { backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 14 },
  label: { color: colors.muted, fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase" },
  button: { backgroundColor: colors.line, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, alignItems: "center" },
  primary: { backgroundColor: colors.accent },
  buttonText: { color: colors.text, fontSize: 16, fontWeight: "600" },
  input: { color: colors.text, borderColor: colors.line, borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 16, backgroundColor: colors.bg, marginTop: 8 },
  error: { color: colors.bad, marginTop: 8 },
  ok: { color: colors.ok, marginTop: 8 },
});
