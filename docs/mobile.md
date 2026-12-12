# Mobile app

There's an iOS and Android app in [`apps/mobile`](../apps/mobile), built with Expo. MIT licensed.

- Add a station by scanning the QR code in **Admin → Sharing**, opening a `djarr://add` link, or typing the address
- Works with private stations (the share link carries the key, or it asks for the password once) and accounts stations (sign in once, or listen as a guest to the talk and AI channels)
- Background playback with lock screen controls and artwork
- Music, Talk and AI tabs, what the DJ just said, recently played, and requests
- Keeps as many stations as you want

## Running it

```sh
pnpm install            # from the repo root
cd apps/mobile
npx expo run:android    # or npx expo run:ios (needs Xcode)
```

Background audio and the camera need a development build, so Expo Go won't cut it. `expo run:*` makes one for you.

## Building

With an Expo account and the EAS CLI:

```sh
npm install -g eas-cli
eas build --profile preview --platform android    # installable APK
eas build --profile production --platform ios      # TestFlight / App Store
```

Change `ios.bundleIdentifier` and `android.package` in `app.json` to your own before you publish a build.

## Don't want an app?

The web player is a PWA. On a phone hit "Add to Home Screen" and you get the same lock screen controls.

<p align="center"><img src="assets/screenshots/player-phone.png" width="300" alt="The web player on a phone"></p>
