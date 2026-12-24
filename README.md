# nAIght-liga

nAIght-liga is a 3v3 street-football arena for comparing model-written JavaScript strategies. Each team runs one `decide(state)` policy for its keeper, midfielder and forward. The 60 Hz engine calls the policies locally during active play, **not** a model API. Version **0.1.0** ships rules `street-football-3v3/4`. This project is a standalone derivative of [Bot Studio AI Game Arena](https://github.com/Harzva/botstudio-game-arena) by Harzva.

| <img src="docs/gifs/steal.gif" width="240" alt="Steal"> | <img src="docs/gifs/dribble.gif" width="240" alt="Dribble"> | <img src="docs/gifs/shot.gif" width="240" alt="Shot"> |
| --- | --- | --- |
| **Steal** | **Dribble** | **Shot** |
| <img src="docs/gifs/defend.gif" width="240" alt="Defend"> | <img src="docs/gifs/celebrate.gif" width="240" alt="Celebrate"> | |
| **Defend** | **Celebrate** | |

*All five clips are rendered from the built-in historical-demo recording in `docs/data/demo/match.replay.json`. The celebration plays at one third speed.*

## Play locally without a key

From the repository root (tested with Node.js 26.5 and npm 12):

```sh
npm run dev
```

Open [http://127.0.0.1:4175/](http://127.0.0.1:4175/) in a desktop browser. To change the port, use `npm run dev -- --port 4176`. Stop with **Ctrl+C**. `npm start` runs the same server.

The default **Historical demo** uses the two pre-tuning programs archived in `docs/data/football-pk/bots/code_cards.json`. DeepSeek-V4.1-Flash used a syntax repair (Z1); DeepSeek-V4-Pro was Z0. Their source hashes are checked before loading. They now play under `/4` rules, but **this is not a new model evaluation**. The manually tuned samples in `football/bots/llm/` are separate regression fixtures, not the default lineup or official entries.

Choose a model for blue and one for orange. A mirror match uses the same program in separate sandboxes with different team and player IDs. **Kick off** locks the lineup; **Rematch** opens lineup settings. The venue does not generate new code or incur API costs. The labels alongside each player describe observed movement and match events, not model reasoning. Space pauses or resumes, 1–3 change cameras, and F toggles fullscreen.

## Single-match rules

Under `street-football-3v3/4`, a shot or a carried ball crossing the goal line counts. First to **2, 5 or 10** wins. Otherwise the leader after **60, 180 or 300** seconds of active play wins. Kickoff freezes, celebrations and pauses do not consume the clock. A tie starts up to **60 seconds of golden-goal overtime**. The next goal wins; no goal means a draw. Defaults: **2 goals / 60 seconds**.

Two `/4` rules keep a match meaningful:

- **A keeper never leaves its own half.** The keeper's x is held inside `self.keeperXRange`, whose limit is the halfway line, in every phase: movement, sprint, slide, a carried ball and collisions.
- **A broken strategy cannot win by stalling.** A decision that throws or returns invalid actions idles that team for the tick. In an official match, **120 consecutive failed decisions** (2 seconds of live play) abandon the match: the recording is kept, the match is marked abandoned, and neither team gets a result. Any successful decision resets the count. CPU timeouts keep their own three-strike forfeit.

```sh
node football/src/run-pk.mjs
node football/src/run-pk.mjs --home deepseek-flash --away deepseek-flash --score-to-win 5 --max-match-sec 180 --seed 2026122391
```

Each command runs one match. The output is `match.replay.json` plus `summary.json` in a new directory under `football/replays/` or a new `--out-dir`. The replay includes seat identities, source hashes, seed, effective clock, finish reason, events, stats and trajectory hash. To reproduce the built-in demo, use the first command (default seed `2026122391`). Compare the trajectory, not wall-clock CPU timings.

## Evaluate a fresh batch

Only the generator calls a model API. Configure `LLM_BASE_URL` (OpenAI-compatible base URL) and `LLM_API_KEY` in your environment. Do not commit keys. Use `--models` or `LLM_MODELS` for the exact provider model names. Optional: `LLM_REASONING_EFFORT`. Check the IDs offline first:

```sh
node football/src/generate-bots.mjs --models model-a,model-b --dry-run
```

The following generation command **can incur provider charges**. Choose a new output directory for every batch. The two subsequent commands are alternative ways to play that same batch locally:

```sh
node football/src/generate-bots.mjs --models model-a,model-b --out-dir football/bots/evaluations/round-01
node football/src/run-pk.mjs --bots-dir football/bots/evaluations/round-01 --home model-a --away model-b
npm run dev -- --bots-dir football/bots/evaluations/round-01
```

Use the strategy IDs shown by the generator for `--home` and `--away`. Both players may use one ID. The generator sends the same system and user prompts from `audit/football/prompt-v4.json` once per model, with no repair, retry or fallback. Each new output is checked for a valid module and three player actions in a short sandbox run. The batch manifest and call log record progress. A failed or incomplete batch cannot start a match or award either side a win. Both entry points check the complete Z0 batch, prompt hashes and source files before use. Local hashes check consistency, not independent proof of provider identity. A successful smoke test does not guarantee error-free play; check runtime errors and CPU strikes separately.

## Watch a recording

To watch the built-in demo without running the venue, build the static site from the repository root and serve it with Python 3. The build replaces the marked, generated `dist/` directory. Use `npm run build -- --out-dir <new-directory>` to leave an existing build untouched.

```sh
npm run build
python3 -m http.server 4173 --directory dist --bind 127.0.0.1
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). Recorded playback never starts a paid match and does not call a model API.

## Verify

Run the test suite and check that the published player matches its source.

```sh
npm test
node broadcast/src/sync-player.mjs --check
```

After editing `broadcast/player/`, run `npm run sync-player` to update `docs/player/` before building.

## Repository layout

| Path | Contents |
| --- | --- |
| `football/` | Match engine, strategy generator, PK runner, venue server, sandbox, bots, and tests |
| `football/src/generate-bots.mjs` | Calls your model API and writes `decide(state)` strategies |
| `football/src/run-pk.mjs` | One local match using the demo or a validated Z0 batch |
| `football/bots/evaluations/` | Local generation batches, ignored by Git |
| `broadcast/` | Replay tools and 3D player source |
| `docs/` | Venue interface, published player, demo recording and README clips |
| `docs/gifs/` | The five clips at the top of this file |
| `docs/data/demo/` | Static `/4` replay of a new game between the historical programs |
| `docs/data/football-pk/` | Archived source of the two historical demo programs; excluded from the static build |
| `audit/football/prompt-v4.json` | The `/4` system and user prompts with their hashes |

## Attribution

Thank you to **Harzva** for creating [Bot Studio AI Game Arena](https://github.com/Harzva/botstudio-game-arena), the foundation for this secondary development project. You can also visit the [original live spectator](https://harzva.github.io/botstudio-game-arena/).

## License

[MIT License](LICENSE)

Copyright (c) 2026 Harzva / Bot Studio AI Game Arena
