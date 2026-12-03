# Test records

| Area | Method | Result |
|---|---|---|
| Guest layout and responsive width | Chromium 157.0.8103.40, v1 and v2 at 1440 × 900, 768 × 1024, 390 × 844 | Six views captured. All root scroll widths matched the viewport. |
| v2 keyboard and converter | Select JPY. Focus 30 days, press Enter, then Right Arrow. | JPY selection and Enter worked. Arrow navigation stayed on the same tab. |
| Google sign-in entry and rollback | Read the fixture callback counter. Load the public fallback URL in the same guest fixture. | One OAuth callback. Fallback applied v1 and cleared the device preference. A v2 query alone left v1. |
| Signed-in v2 alerts | Use ON on desktop and at 390 px, OFF at 390 px. Enter invalid target and attempt a valid save. Reject one tablet save through the fixture. | ON prefills without a write, OFF retains manual save. Invalid targets made zero writes. The simulated failure showed feedback without an alert_saved event. |
| Signed-in v2 trips | Compare ON and OFF, read the seeded progress, then create a valid local trip. | Progress remained visible at 33.3% in both fixture states. ON recorded trip_created after success. OFF hid add and record actions. |
| Existing frontend regression suite | `node --test <release archive>/site/tests/*.test.js` | 251 passed, 0 failed. See [raw log](node-tests.txt). |

Test timestamp, exact URL, release SHA, flag states, event payloads and recorded UI messages are in [browser-results.json](browser-results.json). Guest screenshots with the `market-` prefix use a separate [public snapshot](public-snapshot.json). Signed-in screenshots include a local test account and fixture data only. The fixture was never connected to a live Supabase project.

To replay, export the tracked release with `git archive` to the temp directory identified in [review.py](review.py). Run `python -X utf8 A12/usability-review/review.py` with Python Playwright and Chrome installed. The harness blocks requests outside the loopback review origin. The optional public-snapshot capture downloads only published rates and reads them locally.

The review did not exercise a physical phone, real Google login, real notification delivery, a screen reader, or database authorization. Chart-tab behavior was compared with the W3C APG. This work does not establish WCAG conformance or experiment outcomes.
