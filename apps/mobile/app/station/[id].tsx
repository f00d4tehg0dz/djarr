import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Image, ScrollView, Text, View } from "react-native";
import { ApiError, stationApi, type HistoryItem, type OnAir, type StationInfo } from "../../src/api";
import { channelsFor } from "../../src/connect";
import { streamUrlFor } from "../../src/link";
import type { SavedStation } from "../../src/stations";
import { stations } from "../../src/storage";
import { strings } from "../../src/strings";
import { Button, Card, Field, Label, s } from "../../src/ui";

type Channel = "radio" | "talk" | "ai";

/** The player: tune in, see what's on, ask the DJ for something. */
export default function StationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [saved, setSaved] = useState<SavedStation | null>(null);
  const [info, setInfo] = useState<StationInfo | null>(null);
  const [onAir, setOnAir] = useState<OnAir | null>(null);
  const [script, setScript] = useState<string | null>(null);
  const [host, setHost] = useState<{ name: string | null; show: string | null } | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [channel, setChannel] = useState<Channel>("radio");
  const [ai, setAi] = useState<Awaited<ReturnType<ReturnType<typeof stationApi>["aiNow"]>> | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [talk, setTalk] = useState<{ onAir: OnAir | null; episode: { title: string; show: string } | null } | null>(null);
  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const wantPlaying = useRef(false);

  useEffect(() => {
    void stations.get(id).then((st) => (st ? setSaved(st) : router.replace("/")));
  }, [id]);

  const api = saved ? stationApi(saved) : null;

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const st = info ?? (await api.station());
      setInfo(st);
      if (st.you === "guest" || st.you === "none") {
        // Guests only get the talk and AI channels.
        setChannel((c) => (c === "radio" ? channelsFor(st, true)[0] ?? "radio" : c));
        if (st.you === "none") setProblem("This station needs you to sign in. Remove it and add it again.");
        else setProblem(null);
        if (st.talk?.enabled) setTalk(await api.talkNow());
        if (st.ai?.enabled) setAi(await api.aiNow());
        return;
      }
      const [now, hist] = await Promise.all([api.nowPlaying(), api.history(10)]);
      setProblem(null);
      const item = now.onAir;
      if (item) {
        if (item.host) setHost({ name: item.host, show: item.show });
        if (item.kind === "voice" || item.kind === "news") setScript(item.script);
        else if (item.kind !== "jingle") setOnAir(item);
      }
      setHistory(hist.items.filter((h) => h.kind === "track"));
      if (st.talk?.enabled) setTalk(await api.talkNow());
      if (st.ai?.enabled) setAi(await api.aiNow());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setProblem("This station's password has changed, or you were signed out. Remove it and add it again.");
      } else setProblem("Can't reach the station right now.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, info]);

  // Poll while the screen is visible and the app is in the foreground.
  useFocusEffect(
    useCallback(() => {
      void refresh();
      const timer = setInterval(() => {
        if (AppState.currentState === "active") void refresh();
      }, 10_000);
      return () => clearInterval(timer);
    }, [refresh]),
  );

  const talkOn = channel === "talk" && info?.talk?.enabled ? info.talk : null;
  const aiOn = channel === "ai" && info?.ai?.enabled ? info.ai : null;
  const title = talkOn ? talk?.onAir?.title || talkOn.name : aiOn ? ai?.onAir?.title || aiOn.name : onAir?.title || info?.name || "";
  const artist = talkOn ? talk?.onAir?.artist || "" : aiOn ? ai?.onAir?.artist || "" : onAir?.artist || host?.name || info?.dj || "";
  const artwork =
    aiOn && ai?.song?.cover && saved ? `${saved.url}${ai.song.cover}${saved.key ? `?key=${encodeURIComponent(saved.key)}` : ""}` : undefined;
  const guest = info?.you === "guest";
  const channels: Channel[] = channelsFor(info, guest);

  // Keep the lock screen in step with what's on air.
  useEffect(() => {
    if (wantPlaying.current && info) player.updateLockScreenMetadata({ title, artist, albumTitle: info.name, ...(artwork ? { artworkUrl: artwork } : {}) });
  }, [title, artist, info, player, artwork]);

  function tuneIn(c: Channel = channel) {
    if (!saved || !info) return;
    const source =
      c === "talk" && info.talk?.enabled
        ? { streamUrl: info.talk.streamUrl, shareUrl: info.shareUrl }
        : c === "ai" && info.ai?.enabled
          ? { streamUrl: info.ai.streamUrl, shareUrl: info.shareUrl }
          : info;
    // A live stream: always reconnect, so we never resume minutes behind.
    player.replace({ uri: streamUrlFor(saved, source) });
    player.setActiveForLockScreen(true, { title, artist, albumTitle: info.name }, { showSeekBackward: false, showSeekForward: false });
    player.play();
    wantPlaying.current = true;
  }

  function stop() {
    wantPlaying.current = false;
    player.pause();
    player.setActiveForLockScreen(false);
    player.replace(null);
  }

  const t = strings(info?.language ?? "en");
  const playing = status.playing;
  const buffering = wantPlaying.current && !playing && (status.isBuffering || !status.isLoaded);

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: info?.name ?? saved?.name ?? "" }} />
      {info && (
        <Text style={s.muted}>
          {info.tagline ||
            [t.pickedBy.replace("{dj}", host?.name ?? info.dj), info.djBio].filter(Boolean).join(", ")}
          {host?.show ?? info.show ? ` · ${host?.show ?? info.show}` : ""}
        </Text>
      )}
      <Button
        title={buffering ? t.connecting : playing ? `■  ${t.stop}` : `▶  ${t.tuneIn}`}
        primary
        style={{ marginTop: 18, paddingVertical: 18 }}
        disabled={!info}
        onPress={() => (playing || buffering ? stop() : tuneIn())}
      />
      {problem && <Text style={s.error}>{problem}</Text>}

      {channels.length > 1 && (
        <View style={{ flexDirection: "row", gap: 8, marginTop: 14 }}>
          {channels.map((c) => (
            <Button
              key={c}
              title={c === "radio" ? t.music : c === "talk" ? t.talk : t.ai}
              primary={channel === c}
              style={{ flex: 1, paddingVertical: 8 }}
              onPress={() => {
                if (c === channel) return;
                setChannel(c);
                if (wantPlaying.current) tuneIn(c);
              }}
            />
          ))}
        </View>
      )}

      {guest && <Text style={[s.muted, { marginTop: 12, fontSize: 13 }]}>{t.guestNote}</Text>}

      {talkOn ? (
        <Card>
          <Label>{t.onAir}</Label>
          <Text style={s.big}>{talk?.episode ? `${talk.episode.show}: ${talk.episode.title}` : talk?.onAir?.show ?? talkOn.name}</Text>
          {talk?.onAir && (
            <Text style={[s.muted, { marginTop: 8 }]}>
              {talk.onAir.kind === "talk" ? talk.onAir.script : `♪ ${talk.onAir.title}${talk.onAir.artist ? ` · ${talk.onAir.artist}` : ""}`}
            </Text>
          )}
          <Text style={[s.muted, { marginTop: 10, fontSize: 13 }]}>{t.talkNote}</Text>
        </Card>
      ) : aiOn ? (
        <Card>
          <Label>{ai?.onAir?.show ? `${t.onAir} · ${ai.onAir.show}` : t.onAir}</Label>
          <View style={{ flexDirection: "row", gap: 12, alignItems: "center", marginTop: 4 }}>
            {ai?.song?.cover && api && <Image source={api.image(ai.song.cover)} style={{ width: 72, height: 72, borderRadius: 8 }} accessibilityLabel="" />}
            <Text style={[s.big, { flex: 1 }]}>{ai?.onAir?.title ?? "…"}</Text>
          </View>
          {ai?.playlist && <Text style={[s.muted, { marginTop: 4 }]}>{ai.playlist}</Text>}
          {ai?.song?.instrumental && <Text style={[s.muted, { marginTop: 8 }]}>♪ {t.instrumental}</Text>}
          {ai?.song && !ai.song.instrumental && (
            <>
              <Button title={t.lyrics} style={{ marginTop: 10, paddingVertical: 8 }} onPress={() => setShowLyrics(!showLyrics)} />
              {showLyrics && <Text style={[s.text, { marginTop: 10 }]}>{ai.song.lyrics}</Text>}
            </>
          )}
          <Text style={[s.muted, { marginTop: 10, fontSize: 13 }]}>{t.aiNote}</Text>
        </Card>
      ) : (
      <>
      <Card>
        <Label>{t.onAir}</Label>
        <Text style={s.big}>{onAir ? (onAir.artist ? `${onAir.title} · ${onAir.artist}` : onAir.title) : "…"}</Text>
        {script && <Text style={[s.muted, { marginTop: 8, fontStyle: "italic" }]}>“{script}” · {t.djSays}</Text>}
      </Card>

      {info?.requestsEnabled && api && <RequestBox api={api} t={t} />}

      <Card>
        <Label>{t.recent}</Label>
        {history.slice(0, 10).map((h, i) => (
          <Text key={i} style={[s.text, { marginTop: 6 }]}>
            {h.title}
            {h.artist ? <Text style={s.muted}> · {h.artist}</Text> : null}
          </Text>
        ))}
      </Card>
      </>
      )}
    </ScrollView>
  );
}

function RequestBox({ api, t }: { api: ReturnType<typeof stationApi>; t: ReturnType<typeof strings> }) {
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);

  async function send() {
    if (!text.trim()) return;
    setState({ ok: true, text: t.sending });
    try {
      const r = await api.request(text.trim(), name.trim());
      setText("");
      setState({ ok: true, text: t.looking });
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        const st = await api.requestStatus(r.id);
        if (st.status !== "pending") {
          setState({ ok: st.status !== "rejected" && st.status !== "unmatched", text: st.note ?? st.status });
          return;
        }
      }
    } catch (err) {
      setState({ ok: false, text: (err as Error).message });
    }
  }

  return (
    <Card>
      <Label>{t.ask}</Label>
      <Field value={text} onChangeText={setText} placeholder={t.askPlaceholder} returnKeyType="send" onSubmitEditing={() => void send()} />
      <View style={{ flexDirection: "row", gap: 10, alignItems: "center", marginTop: 4 }}>
        <Field value={name} onChangeText={setName} placeholder={t.name} style={{ flex: 1 }} />
        <Button title={t.send} onPress={() => void send()} style={{ marginTop: 8 }} />
      </View>
      {state && <Text style={state.ok ? s.ok : s.error}>{state.text}</Text>}
    </Card>
  );
}
