# djarr mobile

The djarr listener app for iOS and Android, built with Expo. MIT licensed.

- Add a station by scanning the QR code in the station console (**Sharing**
  tab), opening a `djarr://add` link, or typing its address. Player links
  and stream links work too.
- Private stations: the share link carries a key, or the app asks for the
  listener password once.
- Plays in the background with lock-screen and notification controls
  showing the current song.
- Shows what's on air, what the DJ just said, the current show and host,
  and recently played songs. Ask the DJ for something in plain words.
- Keeps any number of stations.

## Run it

```sh
pnpm install                      # from the repo root
cd apps/mobile
npx expo run:android              # or: npx expo run:ios (needs Xcode)
```

Background audio and the camera need a development build, so Expo Go
won't do. `expo run:*` makes one locally.

## Build for stores or sideloading

With an [Expo account](https://expo.dev) and the EAS CLI:

```sh
npm install -g eas-cli
eas build --profile preview --platform android   # an installable APK
eas build --profile production --platform ios     # for TestFlight / App Store
```

Before publishing your own build, change `ios.bundleIdentifier` and
`android.package` in `app.json` to identifiers you own.

## Tests

```sh
pnpm test        # link parsing, station storage, connecting to private stations
pnpm typecheck
```

The app allows plain `http://` so it can reach stations on a home network.
