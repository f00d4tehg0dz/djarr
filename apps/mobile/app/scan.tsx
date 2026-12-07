import { CameraView, useCameraPermissions } from "expo-camera";
import { router } from "expo-router";
import { useRef } from "react";
import { Text, View } from "react-native";
import { parseStationLink } from "../src/link";
import { Button, s } from "../src/ui";

/** Scan the QR code from the station console's Sharing tab. */
export default function Scan() {
  const [permission, requestPermission] = useCameraPermissions();
  const handled = useRef(false);

  if (!permission) return <View style={s.screen} />;
  if (!permission.granted) {
    return (
      <View style={[s.screen, s.content]}>
        <Text style={s.text}>djarr needs the camera to scan a station's QR code.</Text>
        <Button title="Allow camera" primary style={{ marginTop: 16 }} onPress={() => void requestPermission()} />
        <Button title="Type the address instead" style={{ marginTop: 10 }} onPress={() => router.replace("/add")} />
      </View>
    );
  }
  return (
    <View style={s.screen}>
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => {
          if (handled.current || !parseStationLink(data)) return;
          handled.current = true;
          router.replace({ pathname: "/add", params: { link: data } });
        }}
      />
      <Text style={[s.muted, { padding: 16, textAlign: "center" }]}>Point the camera at the QR code in your station's Sharing tab.</Text>
    </View>
  );
}
