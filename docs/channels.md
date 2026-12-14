# Channels

djarr can run several streams at once. They all come out of the same Icecast and show up on the tuning dial at the top of the web player.

![The tuning dial](assets/screenshots/tuner.png)

It's an old school radio dial. Hit the arrows to jump to the next or previous station, click a station's name to go straight there, or grab the scale and drag the needle across. Let go and it snaps to the closest station and starts playing. Arrow keys work too.

| Channel | Stream | What plays |
| --- | --- | --- |
| Music | `/stream/radio` | Your library with the DJ between songs. Always on. |
| Talk | `/stream/talk` | AI-made talk shows on a weekly schedule |
| AI music | `/stream/ai` | Songs written and rendered by AI, in genre blocks |
| Stations | `/stream/station-1` … `station-6` | Music-only streams from your library, filtered by genre, artist or decade |

## Music

This is the main station. The controller picks the next song (with the brain, or weighted random rotation if you turn AI picks off), writes a link for the DJ, has the voice sidecar record it, and queues both. It always works one song ahead, so a slow brain never causes dead air.

What the DJ talks about:

- Station idents and time checks
- Weather, if you set a location (from Open-Meteo, no key needed)
- The song that's coming up
- Shout-outs for requests
- Show openings when a new DJ comes on

How often they talk is **DJ → Talk before every Nth song**.

### Hits

By default the station plays mostly songs people actually know, not any old album track. Every song gets a hit score:

- **From your library:** a song that's on more than one album (the single, the album, the best-of) or on a greatest-hits record counts as a hit. Remixes, live takes, demos, interludes and skits never do.
- **From ListenBrainz:** each artist's most-played songs, from ListenBrainz's open listening data. djarr finds the artist on MusicBrainz, then asks ListenBrainz for their top recordings. One artist every few seconds in the background, biggest artists first, cached for a month. ListenBrainz has started answering 401 without a token, so grab a free one at listenbrainz.org/settings and paste it under **Music → Hits**. Without it the hits lookups pause (your own files still count), but the genre lookups below keep going.

Under **Music → Hits** you set the mix (75 hits in every 100 songs by default, the rest are deep cuts, never the remixes), see how far the lookups have got, and peek at what counts as a hit. Each extra station can have its own mix, from "hits only" to "whole library". Turn the online lookups off and it goes on the library clues alone.

### Requests

Listeners type what they want in plain words. The brain turns it into a search, the best match goes into the next slot, and the DJ gives them a shout-out. Default limit is 3 requests per listener per hour (change it under **Sharing**). **Admin → Requests** lists what people asked for and which song they got.

```sh
curl -X POST http://localhost/api/requests \
  -H 'content-type: application/json' \
  -d '{"text": "something by Massive Attack", "name": "Sam"}'
```

### Shows and DJs

Under **DJs** you can add more DJs, each with their own name, style, voice and favourite genres, and give them slots on a weekly schedule. Say "The Late Lounge, Fri 22:00 to 02:00, hosted by Max". When the show starts a jingle plays, Max opens the show by name, and the music leans towards Max's genres. Outside of shows, the default DJ is on.

### News

Off by default. Turn it on and the DJ reads a few headlines every hour (or whatever you set), naming the source. Every language has a default feed (BBC for English, tagesschau for German, NHK for Japanese, and so on), or add your own RSS/Atom URLs. Only headlines are used. With a brain they get rewritten for the ear and translated if needed, without adding facts. **Preview headlines** shows you what would air.

Check that the feeds you use are OK with this.

### Jingles, beds and crossfades

Drop audio into your station-audio folder:

- `jingles/` for idents and sweepers. One plays at every show change, and optionally every few songs when the DJ isn't talking.
- `beds/` for WAV music beds. One gets mixed quietly under the DJ and the news.

Playout analyses every song as it's queued, finds where the music actually starts and ends so crossfades skip the silence, and matches loudness across the library (-14 LUFS by default).

## Talk

![Talk channel settings](assets/screenshots/admin-talk.png)

Turn it on under **Talk shows**. The page goes episodes first (what's recorded, what's being made, what's on air), then your shows, then the schedule.

Each show sits there as a one-line card: format, length, who's in it and which voices they use, and when it airs. **Make one and air it** right on the card records an episode and puts it on as soon as it's done. **Edit** opens the whole thing: title, premise, length, format (call-in or conversation), a host, an optional second voice, topics, and how much music goes between segments. If you changed something and hit Make, it saves first, so the episode is made from what you see.

![Editing a show](assets/screenshots/talk-show-editor.png)

The default show is **Talk It Out**, a 90 minute late-night call-in show. A host and a resident counsellor take calls about everyday stuff: dating, friends, family, flatmates, work.

**Everything on it is made up, and the show says so.** Callers are invented fresh for every episode, the counsellor is a fictional character, and the show says at the start and end that it's entertainment, not advice. The prompts keep calls to everyday problems, away from crises, and the counsellor never diagnoses or talks about medication.

How an episode gets made (12 hours ahead of its slot by default):

1. The brain plans it: a title and a list of callers.
2. It writes the opening, each call, and the close as lines for each character.
3. The voice sidecar records every line, with different voices per character where the language has them.
4. Lines are stitched into one file per segment, and songs from your library fill the gaps.

On the player, the talk channel shows the show and who's on it up top, what's being said right now, and what's coming up next.

![Talk channel in the player](assets/screenshots/player-talk.png)

At airtime it cuts straight in on the talk stream (it doesn't wait for the song that's playing to end). Between shows the channel replays recent episodes, or plays music if you turn reruns off. Under **Episodes** you can read any script, put one on air right now, or delete it. An episode that's still being made shows how far along it is ("Writing call 3 of 5…"), and a failed one shows why.

Making episodes is the heavy part. With Chatterbox on CPU it'll happily eat every core while it records. If that's a problem on your box, untick **Make new episodes for the schedule** under Talk shows. The channel keeps running: nothing new gets written or recorded (one that's half made gets dropped), and each show's slot airs one of its episodes you already have, the one that's waited longest for a repeat. **Make one** still works when you want a fresh episode. Tick it again and the schedule picks back up.

### Show templates

![Show templates](assets/screenshots/talk-templates.png)

Don't want to write a show from scratch? **Add a show from a template** opens a gallery of ready-made shows, all original with made-up casts:

| Show | Format | Feel |
| --- | --- | --- |
| Talk It Out | Call-in advice | Balanced |
| The Late Shift | Two night-owl hosts | Talk-heavy |
| Kitchen Table Science | Host and a physicist | Balanced |
| Second Spin | Music chat with a record-shop owner | Music-heavy |
| Fix-It Hour | Call-in DIY help | Balanced |
| The Recipe Line | Call-in cooking questions | Balanced |
| The Campfire | Original spooky stories | Talk-heavy |
| Word Nerds | Word origins and idioms | Talk-heavy |
| The Dugout | Sports talk, no scores | Balanced |
| The Slow Hour | One host, chill reflections | Music-heavy |
| Under the Hood | Call-in car help from two bickering sibling mechanics | Talk-heavy |
| After Hours | Late-night love and relationship call-in, a comedian and a doctor | Talk-heavy |

Every template comes with voices picked for its cast. With Chatterbox on (or Kokoro on an English station) they're already set when you add the show. Each character has a voice dropdown with a ▶ Play button, so you can audition and swap them before you save. DJ personas get the same picker.

Add one and it opens ready to edit. Tweak the names and premise if you like, give it a time slot, and make an episode. **Copy as JSON** on any show gives you something you can paste into another djarr with **Paste a show (JSON)**.

**Episode length** is how long the show runs on the schedule (15 minutes to 3 hours), and every episode fills all of it.

**Music between segments** sets the talk/music mix. "Enough to fill" keeps your number of calls and pads the rest with songs (mostly music). "1 song per break" keeps it talky: djarr plans more calls so the talk fills the time, and tops up with an extra song here and there if the talk runs short. "None" is straight talk the whole way, so a 60 minute show gets a lot of calls (it takes longer to make).

Every character gets their own voice. The host and second voice keep the ones you picked; each caller gets a different voice that nobody else on that episode uses, and the brain says whether each caller is a woman or a man so the voice fits. With Chatterbox there are 27 to pick from.

On a CPU only box a 90 minute episode (about 40 minutes of speech) takes roughly 15 to 40 minutes to write and record, which is why it happens hours early.

## AI music

![AI music settings](assets/screenshots/admin-ai.png)

A stream of nothing but generated songs. Turn it on under **AI music**. Listeners get an **AI** tab with the lyrics and cover art.

How a playlist gets made:

1. **Genres.** You pick the genre blocks in order. Default is pop, hip-hop, rock, electronic and R&B. Each block plays for an hour by default, on the station clock, and the station voice announces each one.
2. **Briefs.** The brain writes 12 songs per genre: a title, a description of the sound, tempo, key, and lyrics in the station language. About 20% are instrumentals. The prompts ask for original songs only, no real artists, no existing lyrics.
3. **Rendering.** [ACE-Step 1.5](https://github.com/ace-step/ACE-Step-1.5) renders them one at a time, only inside the nightly window (01:00 to 06:00 by default) so your GPU is free during the day. **Render now** ignores the window. A song that fails gets three tries.
4. **Rotation.** The first playlist goes live as soon as its first song is ready. After that the next playlist starts 7 days before the 30 day rotation and swaps in on day 30. Old playlists are archived (keeps 3) or deleted, your call.

The channel never falls back to your library. It stays quiet until a song is ready.

**Make a test song** (next to Test the engine) renders one 15 second song straight away, ignoring the night window, and plays it in the console. If it fails you get the engine's actual error, which is the fastest way to tell a missing model from a GPU that's out of memory.

### Running the music model

Songs are saved as FLAC by default. MP3 is an option under **AI music → Audio format**, but recent ACE-Step builds need `torchcodec` to write MP3 and the prebuilt images don't have it.

```sh
docker compose --profile aimusic up -d --build
```

This builds ACE-Step from source at a pinned release and downloads its models (several GB) on first start. You need an NVIDIA GPU and the NVIDIA Container Toolkit.

**Intel Arc** (A770, B570, B580 and friends): use the prebuilt XPU image instead.

```sh
docker compose --profile aimusic-intel up -d
```

It needs `/dev/dri` passed into the container (the compose file does that) and recent Intel GPU drivers on the host. The logs say which GPU it found at startup; if it says "No Intel GPU visible" it's running on the CPU, which works but is very slow. On TrueNAS use the Intel block in the app YAML. Battlemage support in PyTorch is new, so if renders fail on a B-series card, check the `acestep` logs and let me know.

**AMD**: not packaged yet. ACE-Step does run on ROCm, so the console can point at an ACE-Step server you run yourself.

| GPU memory | Settings |
| --- | --- |
| 6 GB or less | `ACESTEP_LM_MODEL=` (empty), and untick "Let the engine plan each song" |
| 6 to 12 GB | Defaults |
| 12 GB or more | `ACESTEP_LM_MODEL=acestep-5Hz-lm-1.7B` for better songs |

On something like a 3090 a full month (60 songs) renders in one night with lots of room. The engine can also live on a different machine: set its URL in the console (or `AI_MUSIC_URL`).

## Stations

![Stations settings](assets/screenshots/admin-stations.png)

Extra music-only streams, set up in **Admin → Stations**. Each one picks from your library by genre, artist and/or decade, so you can have a jazz station next to the main one, or an 80s one, or one that's just a single artist. There's no DJ talk on these, it's just music with crossfades and loudness matching.

- Up to six. Each sits on a fixed slot (`/stream/station-1` to `/stream/station-6`), so links keep working if you rename it.
- The editor tells you how many songs match while you type. Under 20 or so and you'll hear repeats.
- Genres go by the artist, not just the file tag. Lots of libraries (and Plex) tag rock and pop alike as "Pop/Rock", which would put Guns N' Roses on your pop station. So while it looks up hits, djarr also grabs each artist's genres from MusicBrainz, and a station matches on the artist's top three. A genre counts when it ends with the word you typed: `rock` catches hard rock and punk rock, `pop` catches synth-pop and dance-pop but not pop punk. Artists it hasn't looked up yet still go by the tag, loosely (`house` catches `Deep House`). Empty filters mean anything goes.
- Each pick chooses an artist first, then one of their songs, so a band with 300 songs in your library doesn't drown out one with 10.
- A slot only streams while its station is switched on, so unused ones cost nothing.
- Icecast needs one source per stream. `ICECAST_MAX_SOURCES=10` covers the main station, talk, AI and six stations.

Listeners find them on the dial next to everything else, with their description and what's been playing.

![An extra station in the player](assets/screenshots/player-stations.png)

## Album art

The player shows the real cover for whatever's playing. It looks in the song file first, then for a `cover.jpg` / `folder.jpg` next to it, then asks Navidrome, Jellyfin or Plex, and if all that comes up empty it looks the album up on MusicBrainz and grabs the front cover from the Cover Art Archive. You can turn the online lookup off under **Admin → Stations**. Covers are cached in `data/art`, and misses are remembered for a week.

