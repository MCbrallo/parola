<picture><source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset=".github/header-narrow-dark.svg"><source media="(max-width: 700px)" srcset=".github/header-narrow-light.svg"><source media="(prefers-color-scheme: dark)" srcset=".github/header-wide-dark.svg"><img src=".github/header-wide-light.svg" width="100%" alt="Parola. A podcast studio for the iPad where every voice records on its own device."></picture>

![The Parola library on an iPad](.github/library.png)

Parola is a podcast recording app for the iPad. When guests join from somewhere else, each person records their own voice on their own device at full quality, while everyone talks over a live call.

When the session ends, each recording is sent to the host. If the connection drops, only the call is affected, not the recordings.

The app covers four steps. You write the script, record, edit each voice by tapping on its waveform, and export as MP3, WAV or one file per voice. Nothing is uploaded to a server except the live call.

## Built with

Preact and Vite, installed on the iPad as a web app. Audio is recorded with an audio worklet and MP3 files are encoded on the device. A Cloudflare Worker connects the devices, and the audio travels directly between them, or through a TURN server when a network blocks direct connections.

## Run it

```bash
npm install
npm run dev
npm run relay
```

The app runs on http://localhost:5173 and the local relay on http://localhost:8787. `npm run build` creates a static site in `dist/`.

The end to end scenarios in `tools/e2e` drive Chrome with a fake microphone and camera against the preview server. Run `npm run build`, `npm run preview` and then `npm run e2e`. Screenshots go to `shots/`.

## How it was made

I designed Parola and its four steps around the way we record our podcast. The code was written by AI coding agents working from my instructions. I reviewed what they produced, set the checks it has to pass and tested it before publishing.

This repository is a public snapshot. Development happens in a private repository, so the history here starts at the published version.

## Licence

No licence yet, so all rights are reserved.

Made by [Michael Cebral](https://mcebral.com) in Lugo, Galicia. Laika’s podcast is recorded with it.
