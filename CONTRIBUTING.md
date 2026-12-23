# Contributing to Veloci

Thanks for wanting to help. Bug reports are as useful as code.

## Report a bug

[Open an issue](https://github.com/Abudora-0/Veloci/issues/new) and include:

- the version of Veloci and of Windows
- what you did, what you expected and what happened
- the exact error text or a screenshot, with personal details removed

## Suggest a change

Open an issue first for anything bigger than a small fix, so nobody spends a weekend on something that does not fit.

## Set up the project

You need stable Rust, Node.js 18 or newer, uv and ffmpeg.

```
cd engine
uv sync
cd ../app
npm install
npm run tauri dev
```

Before you open a pull request, run the checks:

```
cd app
npm run build
```

## Send a pull request

1. Fork the repo and make a branch.
2. Keep to one topic per pull request, and match the style of the code around your change.
3. Say what changed and how you tested it. Add a screenshot if it can be seen.

Fixes to the translations in `docs/i18n` are welcome too, especially from native speakers.

By sending a change you agree that it is released under the [MIT License](LICENSE). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
