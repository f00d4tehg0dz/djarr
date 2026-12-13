# djarr playout: one shared broadcast.
# The controller decides what plays; this script only mixes and streams.
# - POST /queue  (body: a URI, optionally with annotate: metadata) adds an item
# - GET  /queue  returns how many items are waiting
# - GET  /health returns ok
# The talk channel has its own queue at /talk/queue and its own mount,
# and so does the AI music channel (/ai/queue).
# Every track change is reported to the controller at /internal/on-air.

settings.log.stdout.set(true)
settings.log.file.set(false)
settings.log.level.set(3)
settings.init.allow_root.set(true)

def env(name, default) =
  environment.get(default=default, name)
end

controller_url = env("CONTROLLER_URL", "http://controller:8080")
internal_token = env("INTERNAL_TOKEN", "")
harbor_port = int_of_string(env("PLAYOUT_PORT", "8010"))
music_dir = env("MUSIC_DIR", "/music")
icecast_host = env("ICECAST_HOST", "icecast")
icecast_port = int_of_string(env("ICECAST_PORT", "8000"))
icecast_password = env("ICECAST_SOURCE_PASSWORD", "hackme")
mount = env("STREAM_MOUNT", "radio")
station_name = env("STATION_NAME", "djarr radio")
bitrate = int_of_string(env("STREAM_BITRATE", "192"))
crossfade_seconds = float_of_string(env("CROSSFADE_SECONDS", "3.0"))
# Autocue measures each song (loudness, where the music really starts and
# ends) with ffmpeg, so crossfades skip silent tails and every song plays
# at the same loudness. DJ talk, news and jingles opt out with
# liq_disable_autocue. Set AUTOCUE=false on very slow machines.
use_autocue = env("AUTOCUE", "true") == "true"
if use_autocue then
  settings.autocue.internal.lufs_target := float_of_string(env("LOUDNESS_TARGET", "-14.0"))
  enable_autocue_metadata()
end

# Report every new item to the controller so it can track "on air".
def report(m) =
  payload = json.object()
  list.iter(fun (kv) -> payload.add(fst(kv), snd(kv)), m)
  try
    r = http.post(
      timeout=5.0,
      headers=[("Content-Type", "application/json"), ("X-Djarr-Token", internal_token)],
      data=payload.stringify(),
      "#{controller_url}/internal/on-air"
    )
    if r.status_code == 401 then
      log.important("controller rejected the on-air report: INTERNAL_TOKEN differs between playout and controller")
    elsif r.status_code != 200 then
      log.important("controller answered #{r.status_code} to the on-air report")
    end
  catch err do
    log.important("could not reach controller: #{err}")
  end
end

# What the DJ has scheduled.
dj = request.queue(id="dj")

# Safety net: if the controller falls behind, play random library tracks
# rather than dead air. mksafe below adds silence as the very last resort
# (it is not track-sensitive, so music takes over as soon as it is ready).
safety = playlist(id="safety", mode="randomize", reload_mode="watch", music_dir)
safety = metadata.map(fun (_) -> [("djarr_kind", "safety")], safety)

radio = fallback(id="radio", track_sensitive=true, [dj, safety])

# Report what the fallback selects, before the crossfade: after crossfading,
# track marks no longer carry the request's metadata. Runs off the
# streaming thread (synchronous=false) so a slow controller never stalls
# the audio.
radio.on_track(synchronous=false, fun (m) -> report(m))
# Apply autocue's per-song gain (liq_amplify) before mixing.
radio = amplify(1., override="liq_amplify", radio)
radio = crossfade(duration=crossfade_seconds, radio)
# With autocue every song is already loudness-matched; otherwise even out
# levels on the fly.
radio = if use_autocue then mksafe(radio) else normalize(mksafe(radio)) end

def queue_push(req, res) =
  uri = string.trim(req.body())
  if uri == "" then
    res.status_code(400)
    res.json({error="empty uri"})
  else
    dj.push.uri(uri)
    res.json({queued=true, length=dj.length()})
  end
end

def queue_length(_, res) =
  res.json({length=dj.length()})
end

def health(_, res) =
  res.json({ok=true})
end

harbor.http.register(port=harbor_port, method="POST", "/queue", queue_push)
harbor.http.register(port=harbor_port, method="GET", "/queue", queue_length)
harbor.http.register(port=harbor_port, method="GET", "/health", health)

# The talk channel: AI-produced shows, with music when nothing is scheduled.
if env("TALK_ENABLED", "true") == "true" then
  talk_queue = request.queue(id="talk")
  talk_safety = playlist(id="talk_safety", mode="randomize", reload_mode="watch", music_dir)
  talk_safety = metadata.map(fun (_) -> [("djarr_kind", "safety")], talk_safety)
  # The controller switches library filler off while guests can listen, so
  # this channel only ever plays what djarr made (POST /talk/library on|off).
  talk_library = ref(true)
  talk_safety = switch(id="talk_library", track_sensitive=false, [({talk_library()}, talk_safety)])
  # Not track-sensitive: the moment the next segment is queued it takes over
  # from filler music. (Track-sensitive, a cut-in left a random library song
  # running underneath that then played out in full after the first segment.)
  talk_main = fallback(id="talk_main", track_sensitive=false, [talk_queue, talk_safety])
  # "Air now" and the start of a scheduled show cut in straight away through
  # this queue instead of waiting for the current song to end.
  talk_now = request.queue(id="talk_now")
  # Once the cut-in starts, drop the interrupted song so the show carries
  # on from its own queue afterwards instead of finishing that song.
  talk_now.on_track(synchronous=false, fun (_) -> talk_main.skip())
  talk = fallback(id="talk_channel", track_sensitive=false, [talk_now, talk_main])
  talk = metadata.map(fun (_) -> [("djarr_channel", "talk")], talk)
  talk.on_track(synchronous=false, fun (m) -> report(m))
  talk = amplify(1., override="liq_amplify", talk)
  talk = crossfade(duration=crossfade_seconds, talk)
  talk = if use_autocue then mksafe(talk) else normalize(mksafe(talk)) end

  def talk_push(req, res) =
    uri = string.trim(req.body())
    if uri == "" then
      res.status_code(400)
      res.json({error="empty uri"})
    else
      talk_queue.push.uri(uri)
      res.json({queued=true, length=talk_queue.length()})
    end
  end
  # Cut in now: drop whatever was waiting (old songs, a rerun), play this
  # item at once, and skip the song that was interrupted so it doesn't pick
  # up halfway through afterwards.
  def talk_cut(req, res) =
    uri = string.trim(req.body())
    if uri == "" then
      res.status_code(400)
      res.json({error="empty uri"})
    else
      talk_queue.set_queue([])
      talk_now.set_queue([])
      talk_now.push.uri(uri)
      log.important("talk: cutting in now")
      res.json({queued=true, length=talk_queue.length()})
    end
  end
  def talk_library_set(req, res) =
    on = string.trim(req.body()) != "off"
    if on != talk_library() then log.important("talk: library filler " ^ (if on then "on" else "off" end)) end
    talk_library := on
    res.json({library=on})
  end

  harbor.http.register(port=harbor_port, method="POST", "/talk/queue", talk_push)
  harbor.http.register(port=harbor_port, method="POST", "/talk/library", talk_library_set)
  harbor.http.register(port=harbor_port, method="POST", "/talk/now", talk_cut)
  harbor.http.register(port=harbor_port, method="GET", "/talk/queue", fun (_, res) -> res.json({length=talk_queue.length()}))

  output.icecast(
    %mp3(bitrate=bitrate),
    host=icecast_host,
    port=icecast_port,
    password=icecast_password,
    mount=env("TALK_MOUNT", "talk"),
    name="#{station_name} Talk",
    description="AI-produced talk shows",
    fallible=false,
    talk
  )
end

# The AI music channel: only generated songs, in genre blocks. No library
# fallback, so it stays all-AI; silence until the first song is rendered.
if env("AI_ENABLED", "true") == "true" then
  ai_queue = request.queue(id="ai")
  ai = metadata.map(fun (_) -> [("djarr_channel", "ai")], ai_queue)
  ai.on_track(synchronous=false, fun (m) -> report(m))
  ai = amplify(1., override="liq_amplify", ai)
  ai = crossfade(duration=crossfade_seconds, ai)
  ai = if use_autocue then mksafe(ai) else normalize(mksafe(ai)) end

  def ai_push(req, res) =
    uri = string.trim(req.body())
    if uri == "" then
      res.status_code(400)
      res.json({error="empty uri"})
    else
      ai_queue.push.uri(uri)
      res.json({queued=true, length=ai_queue.length()})
    end
  end
  harbor.http.register(port=harbor_port, method="POST", "/ai/queue", ai_push)
  harbor.http.register(port=harbor_port, method="GET", "/ai/queue", fun (_, res) -> res.json({length=ai_queue.length()}))

  output.icecast(
    %mp3(bitrate=bitrate),
    host=icecast_host,
    port=icecast_port,
    password=icecast_password,
    mount=env("AI_MOUNT", "ai"),
    name="#{station_name} AI",
    description="Songs written and performed by AI",
    fallible=false,
    ai
  )
end

# Extra music stations: library songs picked by the controller, one mount
# each (station-1 ... station-6). Every slot exists from the start but its
# output only runs once the controller switches the station on, so unused
# slots cost nothing and don't take an Icecast source.
def station_slot(n) =
  q = request.queue(id="station_#{n}")
  src = metadata.map(fun (_) -> [("djarr_channel", "station-#{n}")], q)
  src.on_track(synchronous=false, fun (m) -> report(m))
  src = amplify(1., override="liq_amplify", src)
  src = crossfade(duration=crossfade_seconds, src)
  src = if use_autocue then mksafe(src) else normalize(mksafe(src)) end
  station_out = output.icecast(
    %mp3(bitrate=bitrate),
    host=icecast_host,
    port=icecast_port,
    password=icecast_password,
    mount="station-#{n}",
    name="#{station_name} #{n}",
    description="A djarr music station",
    start=false,
    fallible=false,
    src
  )
  base = "/station/#{n}"
  harbor.http.register(port=harbor_port, method="POST", "#{base}/queue", fun (req, res) -> begin
    uri = string.trim(req.body())
    if uri == "" then
      res.status_code(400)
      res.json({error="empty uri"})
    else
      q.push.uri(uri)
      res.json({queued=true, length=q.length()})
    end
  end)
  harbor.http.register(port=harbor_port, method="GET", "#{base}/state", fun (_, res) -> res.json({on=station_out.is_started(), length=q.length()}))
  harbor.http.register(port=harbor_port, method="POST", "#{base}/start", fun (_, res) -> begin
    station_out.start()
    res.json({on=true})
  end)
  harbor.http.register(port=harbor_port, method="POST", "#{base}/stop", fun (_, res) -> begin
    station_out.stop()
    q.set_queue([])
    res.json({on=false})
  end)
end
list.iter(station_slot, [1, 2, 3, 4, 5, 6])

output.icecast(
  %mp3(bitrate=bitrate),
  host=icecast_host,
  port=icecast_port,
  password=icecast_password,
  mount=mount,
  name=station_name,
  description="An AI DJ radio station",
  fallible=false,
  radio
)
