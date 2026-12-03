# FX Alert v2 usability review

[Designer Issue #88](https://github.com/XYSMR/fx-alert/issues/88) · [Reviewed release b4614ee](https://github.com/XYSMR/fx-alert/commit/b4614eec5e748f681d2d1a02b131ff426bff8f9c) · [Developer rollout plan #81](https://github.com/XYSMR/fx-alert/issues/81)

I compared the original v1 and v2 interfaces in Chromium on 3 December 2026. I used local authentication and transport fixtures for signed-in flows. The guest screenshots marked `market-` use a dated public FX Alert market snapshot rendered locally. This is an expert review across browser viewports. Physical devices, live sign-in, backend authorization, and Production writes were outside the run.

| ID | Page / severity | Observation and impact | Reproduction and recommendation | Evidence |
|---|---|---|---|---|
| U1 | v2 trend periods / Medium | Enter selected 30 days. Right Arrow left focus and selection on 30 days on all three viewports. Keyboard users expecting tab navigation must step through the controls another way. | Open v2, focus 30 days, press Right Arrow. Implement Left/Right focus traversal and focus management for the horizontal tab list. If the controls are filters, use and test the corresponding button-group semantics. | [Original chart crop](screenshots/v2-mobile-period.png), [browser observations](browser-results.json), [W3C tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) |
| U2 | v2 Quick Target / Low | On the 390 px viewport, suggestion chips measured 22 CSS px high. This short hit area leaves less vertical tolerance in a form operated by touch. Actual tap error rates were outside the review. | Open Add Alert, select JPY, measure a suggestion's bounding box. Try a larger hit area, for example 44 px high, then retest wrapping and reach on a phone. | [ON form](screenshots/v2-mobile-quick-on.png), [browser observations](browser-results.json) |

Both recommendations are open for Developer review. The reviewed flows had no demo-blocking issue in the isolated run.

## What held up

- The two versions fit the 1440, 768 and 390 px guest viewports without root horizontal overflow. The v2 desktop view puts the converter beside the chart. The mobile layout keeps the rate cards and chart reachable in a stacked view.
- V2 selected JPY in the converter and switched the trend period on Enter. The Google sign-in control reached the expected OAuth entry callback in the fixture.
- Quick Target ON populated the target field before any write. An explicit save recorded a single alert write and distinct click/save events. OFF exposed the manual field and no suggestions. Invalid text made no write. A simulated rejected save displayed an error and did not emit `alert_saved`.
- Trip Plan ON displayed progress and exposed creation controls. Creating a valid fixture trip produced the trip write and `trip_created`. OFF retained the progress display and hid add and record actions.
- The emergency `?layout=v1` URL returned to v1 and cleared the remembered layout. The `?layout=v2` URL left a clean guest session on v1.

See [test records](test-records.md) for scope and replay details.
