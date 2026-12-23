# Owned support, releases, and engine inventory

The independent Windows release line is [maximalang/donutOS releases](https://github.com/maximalang/donutOS/releases). For example [free-28](https://github.com/maximalang/donutOS/releases/tag/free-28) is associated with `debf866`. The PE/app version 0.36.0 does not identify a particular fork release or authenticate an executable. Changes described below are source changes after that tag, not proof of installation.

| User workflow | What this fork actually does | What this does not prove |
| --- | --- | --- |
| About → project / releases | Offers the fork project and its release listing. No background/manual upstream version query in this distribution. Opening a listing is an explicit action. | No claim that the current copy is the newest; no fabricated semver release/tag or automatic install. |
| Report a problem | All entry points open the same local dialog. A deliberate click opens only the fork's public Issues list, with no report, account email or logs. Also declines the MCP sender before reading diagnostics or spending sender quota. Local diagnostics can be read separately by explicit request. | No privately hosted issue receiver or silent forwarding. |
| Versions, including manual refresh and old cache | The third-party engine has no independently verified download feed in this distribution. Its cached remote entries do not turn into available downloads, neither the public native download command nor the raw metadata client visits the vendor, direct lookup does not manufacture a URL, and the UI distinguishes unavailability from “up to date.” | No replacement download, vendor account access, network catalogue or runtime engine capability is inferred. |
| Installed versions | Shows only registered, safe identifiers that pass the existing local installation presence check. No registry repair, download or launch is performed by this read. Corrupt or unreadable registration is unknown, not “none installed.” A missing/empty registry means no confirmed registrations, not an absence of all browsers. The About view labels both engine families as registry identifiers, not PE product versions; repackaged copies can have a different embedded version. | Presence on disk is not a functional, licensing, or compatibility test. |

Source attribution and license notices are separate from active product destinations and remain in place. A tool list is a protocol inventory, not an end-to-end test of all advertised workflows. Offline tests here do not certify live profiles, arbitrary web navigation, graphical flow or a newly shipped artifact.

**Repeatable isolated checks** (Node 24, Python 3, Rust; no running DonutOS or real credentials):
- `node --test src/lib/donut-distribution.test.mjs src/lib/donut-catalog-boundary.test.mjs`
- `python scripts/check-owned-mcp-feedback.py` (requires locally cached serde_json, cargo offline)
- `python scripts/check-owned-engine-catalog.py` (cached serde/serde_json, offline Cargo, temporary inert files)

The last two compile exact selected production routes with counting substitutes at external boundaries; neither is a full application build or live network test.
