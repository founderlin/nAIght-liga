# nAIght-liga · 3v3 AI Football

**Desktop development plan** · [Open the interactive preview](design/desktop.html) · [Lineup](design/poster.webp) · [Kit check](design/lineup.webp) · [Azure goal](design/left.webp) · [Amber goal](design/close.webp)

Turn the existing spectator site into a desktop venue for 3v3 AI football. Retain the simulation, replay and broadcast framework. Publish only the football venue and its recordings. Every screen, match event and model status will be in English.

**One control mode applies to both teams for the entire match.** Assign a model to each player or one to each team, then kick off. Pause keeps the lineup locked. To change it, choose **Rematch**, edit the next lineup and confirm a new match.

![Desktop setup with six individual model selectors and original brick players under street floodlights.](design/setup.png)

**What works today.** Open `design/desktop.html` directly in a desktop browser. The controls, 3D figures, street court and cameras run locally. Every lineup plays the same recording of two generated strategies. The model selectors illustrate the proposed assignments and make no API calls. The live venue uses local generated strategies. The live inference proposals below describe a separate design study.

## 1. Match flow

| State | What the spectator can do | What the server must guarantee |
| --- | --- | --- |
| **Match setup** | Choose **Per player** or **Per team**, assign models, pick first to 5 or 10 and review the request cap. | No model requests before **Kick off**. Validate every assignment, then create the match atomically. |
| **In play** | Watch the score, possession, current actions and model status. Switch camera, inspect a player, pause or request a rematch. | Freeze the control mode, assignments, inference profile, scoring rule and cap. Reject edits even from a second tab. |
| **Paused** | Resume the same match or choose **Rematch**. | Freeze the simulation and stop new requests. Late responses cannot alter play. Already sent requests can still incur costs. |
| **Rematch setup** | Start with a copy of the last settings. Change mode or lineup. **Cancel** returns to the prior match. | Pause the original match first. Keep its score, clock, lineup and usage until the new configuration passes validation. Cancelling leaves play paused or restores the final result. |
| **Start rematch** | The new lineup takes the field at 0–0. | Archive the prior result or mark a mid-match restart as abandoned, without awarding a win. Use a new match ID. Clear old commands, events, timers, scene state and rolling frames together. |
| **Full time** | Review goals, team stats and model usage, replay the match or choose **Rematch**. | No automatic paid restart. Playback only reads recorded data. |

**Try it in the preview.** Start in **Per player**, pause and choose **Next goal**. The score becomes 0–1. Choose **Rematch → Per team → Cancel**. The game must still show 0–1 with six independent controllers. Repeat and choose **Start rematch**. The new game must show 0–0, two controllers and the ball at midfield. Repeat in the other direction. In production, also test refresh and double-clicks during both transitions.

### How model control works

| | Per player · proposed default | Per team |
| --- | --- | --- |
| Selection | Six assignments, one for each keeper, midfielder and forward. Allow the same model in several slots. | Two assignments, one for Azure and one for Amber. |
| Input | Each player sees its own role, possession, teammates, opponents and last accepted action. | Each controller sees all three teammates, their roles and the same public match state. |
| Output | One validated action for the assigned player. | Three actions keyed by player slot. Validate the entire response and apply all three on the same tick. |
| Cost display | Six requests per complete decision round. A 360-request cap funds at most 60 full rounds. | Two requests per complete round. The same cap funds at most 180 full rounds. A team response can use more tokens. |
| Inspector | Six independent model states, timing and usage counters. | Two model states with three subordinate actions each. Charge each team response once. |

Keep the two draft lineups separately so switching back preserves edits. Always maintain six stable player IDs. Link each player to a controller ID, with six controllers in **Per player** or two in **Per team**. Draw actions and targets by player ID. Count requests, latency and tokens by controller ID. Choosing the same model for all six players must still produce six independent requests in **Per player**. List server-configured models only. Store credentials on the server.

Take one world snapshot per decision round and dispatch both sides together. Apply valid replies at the same simulation boundary under a shared deadline. The 60 Hz engine continues between rounds. Expire stale movement, discard late commands after possession changes or restarts, and consume a shot only when the engine accepts it. Record timeouts and any fallback explicitly. Never present a fallback as a model decision.

### Changes to the live service

Keep `/api/live/state`, `/api/live/events` and `/api/live/control`. The current service runs six independent loops and uses `mode` for inference speed. Add a separate `controlMode` of `player` or `team` and group it with the assignments, inference profile, goal target and request cap in a single match configuration.

Allow **Kick off** only from initial setup and **Resume** only from a paused match. Retire `--auto-start` and the direct `reset`, `mode` and `scoreToWin` actions. After full time, **Watch again** plays the recording. Only **Start rematch** can open a new live match.

| Current behavior | Required change | Test |
| --- | --- | --- |
| The displayed goal target can change after kickoff while the engine retains its original target. | Validate the entire configuration on kickoff or confirmed rematch. Render the server’s accepted configuration. Reject edits while running or paused. | Try to change a five-goal game to ten in another tab. Both tabs and the engine must still finish at five. |
| Reset can show 0–0 over the previous goal scene. | Send a new match ID and initial frame together. Clear the previous timeline even when only one frame has arrived. | Restart immediately after a goal. The first visible frame must show the ball at midfield and a zero clock. |
| Late replies can land during pause. The current counter increments only after a successful response. | Reserve attempts before dispatch. Tag replies with match and round IDs. Invalidate pending rounds on pause. Ignore stale actions while recording usage against the originating match. | Delay one reply across pause, resume and rematch. Simulate a timeout and a retry at the cap. No stale move may execute and total attempts must stay within the cap. |

Start and rematch requests carry a unique request ID and the expected match revision. Rematch also identifies the original match. Replaying a request returns the same result. A conflicting revision reloads the current state. Validate that team replies contain slots 0, 1 and 2 exactly once. Reject a malformed set as a unit, report it and keep the prior movement only until its expiry.

## 2. Desktop broadcast and art direction

**One English-language surface.** Use the original stage, score strip, timeline and side panel. The default route opens the lineup. A static build without a live server opens a clearly labeled replay and explains why live kickoff is unavailable. Keep match history and usage one click away. Remove the separate live-page detour.

- **Before kickoff** use a low, central camera and a lit six-player lineup. Give the start button the only strong action color. Show model choice, role and request count together.
- **During play** make the pitch dominant. Keep the score, match clock, locked mode and pause control visible. Separate the current action from the next pending request. For example, show “Covering the near post” with “Awaiting next move” beneath it. Show latency and usage on demand. Replace free-text `why` with intent codes mapped to English. Return safe error codes. Keep raw reasoning and provider responses out of the stream and exports.
- **Camera controls** offer Broadcast, Close and Tactical. The tactical board shows the accepted target, including a moving receiver or interception point. Keep player labels out of the ball path. Space pauses or resumes, 1–3 switch cameras and F toggles fullscreen. Ignore shortcuts inside form controls.
- **Typography** pairs condensed italic match titles with sans-serif controls and fixed-width clocks and counters. The preview uses Avenir Next Condensed, Helvetica Neue and Menlo with system fallbacks. Use short labels such as “Lineup locked” and “Rematch to change control”. Translate tooltips, errors, event names, empty states, exports and accessible labels as well.
- **Desktop checks** cover 1280×720, 1440×900 and 1920×1080, window resizing and fullscreen. Keep kickoff, mode, score and both squads visible without page scrolling. Collapse secondary details before shrinking the pitch. Check Chrome, Edge and Safari with a 2D fallback when WebGL is unavailable.

![Per team in play with a locked lineup, a model for each team, six current actions and a rematch button.](design/match.png)

### Original brick heroes

| Team | Outfield kit | No. 1 keeper | Additional identification |
| --- | --- | --- | --- |
| Azure | Electric blue `#1675FA`, navy shorts | Lime `#C0F238` | Blue armbands and boot trim |
| Amber | Orange `#FF671C`, white shorts | Violet `#B84AFB` | Orange armbands and boot trim |

Use cylindrical heads, molded torsos, hinged legs, gripping hands and different helmets, hair and visors. Keep the kit independent of the head and model provider. Both keepers wear long sleeves, white gloves and a large 1. Show GK and the team color on the tactical board and in the inspector. Preserve the keeper role through a tackle, change of possession or change of ends. Old replays without assigned roles need an explicit mapping or a neutral label.

Remove spectator figures, stands, crowd updates and celebration jumps in the background. Frame the [full pitch](design/wide.webp) with steel mesh, brick walls, a skyline, overhead floodlights and blue and amber light strips. Use neutral fill on the ball and goal lines. Bake static lighting where possible. Reserve real-time shadows for moving objects. Check the two keepers from each end with labels off.

## 3. Fix motion and scoring before tuning the look

The simulation runs at 60 Hz, records at 30 Hz and streams updates at 20 Hz. The current client rebuilds a four-second timeline from each update. At the limit, every window ends at the same local tick, 239. This explains why positions can keep changing while a runner’s legs freeze. The observations below use a mock provider, controlled inputs and the current replay. The final column sets targets for the next build.

| Observed issue | Change | Acceptance check |
| --- | --- | --- |
| In one browser sample, 45 draws triggered 38 scene initializations. Pausing still rebuilt the scene. | Reuse the Three.js stage by match and kit identity. Send a snapshot on connection, then append frame and event deltas. | One scene initialization during a continuous 60-second match with no graphics reset. No repeated identical frames while paused. |
| At 120 recorded frames the rolling window resets its origin. In a one-second constant-speed test the player moved 120 field pixels while the hip angle and ball roll stayed unchanged. | Use absolute ticks. Carry forward accumulated distance, leg phase and ball rotation when old samples leave the buffer. Render between snapshots with a small time buffer. | Run beyond 4 seconds and through several window changes. No frozen limbs, backward phase jumps or skating. The same tick on replay shows the same pose. |
| A pass or shot on the newest frame accesses a future frame that has not arrived. | Keep the flight open until another frame exists. Split at a restart or teleport. | A one-frame kickoff, last-frame pass, shot, goal, reconnect and reset all render without an exception or stale frame. |
| The rig uses a running cycle while the engine moves the ball with a separate distance function. | Drive rigid hip swing and opposite arms from actual displacement. Lock the planted foot briefly. Record the tick and foot of each dribble touch. Use shorter steps while dribbling, then plant, strike and follow through. Infer touches from ball distance for older recordings. | Inspect straight runs, sprint stops, 180° turns, wall turns, steals, passes and shots at 1× and 0.25×. The ball never clips through the legs. Boot contact and ball release agree within one recorded frame. |
| A controlled carry reached x = 966.26 beyond the 960 goal line at y = 280. Play continued at 0–0. | The proposed rule would apply the existing goal-crossing test to carried balls too. Credit the carrier, handle own goals and record one event. Version the rules separately from graphics. | Test both goals, exact line, post, above-bar, full crossing and immediate reset. Check that each valid crossing adds one goal. Preserve old replay results. |

Start with [the live client](../docs/night-league.mjs) and [the service](src/live-server.mjs). Keep a 100 ms interpolation buffer as a starting point and measure the trade-off between latency and smoothness. Share the [timeline](../broadcast/player/football-timeline.mjs), [rig](../broadcast/player/football-rig.mjs) and [3D stage](../broadcast/player/football-3d.mjs) with replay. Keep scoring in [the physics engine](src/physics.mjs). A visual correction must never move the authoritative ball or rewrite a recorded outcome.

## 4. Football-only migration

1. **Protect the current work.** Inventory tracked files and local additions, especially the live server, model scripts, preview fixtures and archived matches. Preserve untracked data outside the release. Keep the original license and attribution.
2. **Keep the framework.** Retain `football/`, the football replay codec and EDL, `broadcast/` rendering and export, the spectator stage, the football audit and the `botstudio.arena-spectator-catalog/1` schema. Make `docs/index.html` the single entry point. Fix the current live server’s return link, which opens the live page again. Redirect old live and football links to their correct state.
3. **Publish the football venue.** Keep the player mirror in sync with `npm run sync-player`. Run `npm run build` and publish only `dist/`. Include the football assets, catalogs, recordings, audit and licenses.
4. **Separate data sources.** The main catalog currently features 105 baseline games. Five generated-strategy games live in a separate preview catalog. Keep baseline fixtures for regression testing. Label generated-code replays separately from live model games. Fix the preview link that switches to a baseline game after refresh. Update the catalog writers, EDL subtitle, standings, audit and verifier together.
5. **Preserve the match record.** Save the actual model assignments, accepted actions and ticks, score, costs, finish reason and replay. Use recorded actions for live verification. A seed alone cannot reproduce a fresh model call. Expose only sanitized intent summaries. Keep historical deep links stable.

## 5. Delivery order and release gates

| Order | Work and proposed owner | Exit condition |
| --- | --- | --- |
| 1 | Engine and broadcast engineering | Turn the five reproductions into failing tests. Fix timing, scene reuse, touch animation and goal boundaries. Run the same trace through live and replay. |
| 2 | Match service and desktop UI | Implement the two controller types, immutable per-match settings and reversible rematch setup. Prove six versus two calls with a local provider. |
| 3 | Frontend and 3D design | Integrate the original brick kits and empty night court. Use one football entry point. Verify both keepers, all cameras and English-only copy. |
| 4 | QA and release engineering | Run the football, catalog, audit and browser suites. Check a fresh checkout, a static replay build and a local live server. Record a desktop run with frame timings, a rematch and a goal replay. |

**Failure cases to block release.** A missing key disables live kickoff. A provider outage pauses with a clear recovery action. Reserve requests before dispatch, including failures and retries, so the cap cannot be exceeded. If the next full round cannot fit, stop with a budget message and offer review or rematch. Pause after the last viewer disconnects, allowing a short reconnection window. Refresh must restore the server’s match without starting another.

### Verification record

| Tested locally | Result | Still required for release |
| --- | --- | --- |
| Standalone preview in a Chromium browser | Opened from disk with zero HTTP requests. Both directions of rematch, cancellation, saved assignments and all three cameras passed. The recorded game ended 5–3 or 10–8 depending on the goal target. | Run the same flow with a mock service that counts real dispatches. Exercise delayed and invalid replies, duplicate clicks, reconnects and conflicting tabs. |
| Desktop layout | At 1280×720, 1440×900 and 1920×1080 the match and both rematch forms fit without scrolling or clipped controls. | Check Edge and Safari, fullscreen, keyboard access, long model names and the WebGL fallback. |
| Existing repository | All 16 football tests passed. `node broadcast/src/sync-player.mjs --check` reported no drift. | Cover the live failures above, verify every catalog and asset link, then run `npm test` from the repository root. |

The preview embeds a copy of `football_pk_flash_vs_pro_g1` with the original intent text removed. The numbered roles illustrate the proposed kits. Historical strategies may move the No. 1 player away from goal. To rebuild the preview from the repository root, run `bun football/design/source/build.mjs`. The [figure](design/source/brick-player.mjs) and [street court](design/source/street-court.mjs) are reusable Three.js modules.

**Decisions to validate.** Per player is the proposed default. Both sides use the same control mode in this version. Carrying the ball over the line would change scoring and needs rule-version approval before publication. Release owners, delivery dates and reference hardware are unassigned. Additional tournaments, cosmetic unlocks and external sharing can wait.
