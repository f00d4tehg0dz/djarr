import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text } from "react-native";
import { connect, unlock } from "../src/connect";
import { parseStationLink, type StationRef } from "../src/link";
import { stations } from "../src/storage";
import { Button, Card, Field, s } from "../src/ui";
import type { StationInfo } from "../src/api";

/**
 * Add a station: typed address, a scanned QR code, or a djarr://add link
 * opened from the share page (djarr://add?url=...&key=...).
 */
export default function Add() {
  const params = useLocalSearchParams<{ url?: string; key?: string; link?: string }>();
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ ref: StationRef; info: StationInfo } | null>(null);
  const [password, setPassword] = useState("");

  async function finish(ref: StationRef, info: StationInfo) {
    const saved = await stations.save(ref, info.name);
    router.replace({ pathname: "/station/[id]", params: { id: saved.id } });
  }

  async function tryRef(ref: StationRef | null) {
    setError(null);
    if (!ref) {
      setError("That isn't a station address. Try something like radio.example.com or 192.168.1.20:8480.");
      return;
    }
    setBusy(true);
    const r = await connect(ref);
    setBusy(false);
    if (r.status === "error") setError(r.message);
    else if (r.status === "needs-password") setPending({ ref: r.ref, info: r.info });
    else await finish(r.ref, r.info);
  }

  // Opened from a link or the scanner.
  useEffect(() => {
    const fromLink = params.link
      ? parseStationLink(params.link)
      : params.url
        ? parseStationLink(`djarr://add?url=${encodeURIComponent(params.url)}${params.key ? `&key=${encodeURIComponent(params.key)}` : ""}`)
        : null;
    if (fromLink) {
      setAddress(fromLink.url);
      void tryRef(fromLink);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.link, params.url, params.key]);

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        {!pending ? (
          <Card>
            <Text style={s.text}>Station address</Text>
            <Field
              value={address}
              onChangeText={setAddress}
              placeholder="radio.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={() => void tryRef(parseStationLink(address))}
            />
            <Text style={[s.muted, { marginTop: 8 }]}>A player link or a stream link works too.</Text>
            <Button title="Add station" primary style={{ marginTop: 14 }} disabled={busy} onPress={() => void tryRef(parseStationLink(address))} />
          </Card>
        ) : (
          <Card>
            <Text style={s.big}>{pending.info.name}</Text>
            <Text style={[s.muted, { marginTop: 6 }]}>This station is private. Enter the listener password.</Text>
            <Field value={password} onChangeText={setPassword} secureTextEntry placeholder="Password" autoFocus />
            <Button
              title="Unlock"
              primary
              style={{ marginTop: 14 }}
              disabled={busy || !password}
              onPress={async () => {
                setBusy(true);
                const ref = await unlock(pending.ref, password);
                setBusy(false);
                if (ref) await finish(ref, pending.info);
                else setError("That password didn't work.");
              }}
            />
          </Card>
        )}
        {busy && <ActivityIndicator style={{ marginTop: 16 }} />}
        {error && <Text style={s.error}>{error}</Text>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
