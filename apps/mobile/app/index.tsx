import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Alert, FlatList, Pressable, Text, View } from "react-native";
import type { SavedStation } from "../src/stations";
import { stations } from "../src/storage";
import { Button, s } from "../src/ui";
import { colors } from "../src/theme";

export default function Home() {
  const [list, setList] = useState<SavedStation[] | null>(null);
  useFocusEffect(
    useCallback(() => {
      void stations.list().then(setList);
    }, []),
  );

  return (
    <View style={s.screen}>
      <FlatList
        contentContainerStyle={s.content}
        data={list ?? []}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <Text style={[s.muted, { marginBottom: 8 }]}>
            Your stations. Each one is a single live broadcast with its own AI DJ.
          </Text>
        }
        ListEmptyComponent={
          list ? (
            <View style={s.card}>
              <Text style={s.text}>No stations yet.</Text>
              <Text style={[s.muted, { marginTop: 6 }]}>
                Scan the QR code from your station's console (Sharing tab), or type its address.
              </Text>
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => router.push({ pathname: "/station/[id]", params: { id: item.id } })}
            onLongPress={() =>
              Alert.alert(item.name, "Remove this station from the app?", [
                { text: "Cancel", style: "cancel" },
                { text: "Remove", style: "destructive", onPress: () => void stations.remove(item.id).then(() => stations.list().then(setList)) },
              ])
            }
            style={s.card}
          >
            <Text style={s.big}>{item.name}</Text>
            <Text style={[s.muted, { marginTop: 4 }]}>
              {item.url.replace(/^https?:\/\//, "")}
              {item.key ? " · private" : ""}
            </Text>
          </Pressable>
        )}
        ListFooterComponent={
          <View style={{ flexDirection: "row", gap: 10, marginTop: 20 }}>
            <Button title="Scan QR code" primary style={{ flex: 1 }} onPress={() => router.push("/scan")} />
            <Button title="Type address" style={{ flex: 1 }} onPress={() => router.push("/add")} />
          </View>
        }
      />
      <Text style={{ color: colors.muted, textAlign: "center", paddingBottom: 24 }}>Long-press a station to remove it.</Text>
    </View>
  );
}
