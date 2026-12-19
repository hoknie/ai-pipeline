# Changelog

Every notable change of aip. Sections are written by `scripts/changelog.sh` from the
Conventional Commits between release tags; the release on GitHub carries the section of its tag.
The versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Other

- Create LICENSE (bd928c4)
- **docs:** Changelog updated (1b5fab0)

## [0.7.1] - 2026-12-19

### Features

- **runs:** Gate code reviews on TypeScript checks before QA (23a1f84)
- **tests:** Updated test for time purpose (5030b74)
- **docs:** Changelog updated (693fd12)
- **docs:** Updated (579c17d)
- Streamline managed review cycles, improve Pi token accounting and automate QA verification (ea08f22)
- **AIP-508:** Escalate individual repair attempts without switching the entire run (d85dc8c)
- Updated guidance (baf79b0)
- Ui fixes and updates (f3924b3)
- **AIP-507:** Added attempt observe (f19119c)
- Ui updates (c5f1cc5)
- **AIP-506:** Add attempt timing and progress observability (8b333c3)
- **AIP-505:** Add sequential execution of structured plan units (4be1d5f)
- **AIP-516:** Display artifacts and images in a modal (240a794)
- **AIP-513:** Added continue after timeout (8fb91e7)
- **AIP-515:** Gate improvements behind a feature flag (05dddfc)
- Added worker checks (e83f498)
- **AIP-514:** Add experimental feature flags (613e7f6)
- **AIP-512:** Add single-unit write admission and persistent budget (8d6fa35)
- **AIP-489:** Add improvement settings and dashboard (bcaf1b7)
- **AIP-488:** Add human decisions for improvement proposals (8bccfef)
- **AIP-502:** Add managed checks with receipts and retained output (387ce4d)
- **AIP-501:** Add verification receipts and freshness tracking (4758bdf)

### Fixes

- Updated tests perf (e24637e)
- Updated improve link (c3d4b1d)
- Removed useless block (746ac21)

### Tests

- **runs:** Expand managed implementation coverage and fix verification input types (901201c)
- **AIP-490:** Cover and document the harness improvements lifecycle (af770f5)

### Other

- **build:** Bump version (205356b)
- **ci:** Fix error output (f0dcb4f)
- **docs:** Changelog updated (0bd2de2)
- Updated specialists (3d73095)
- **AIP-503:** Hand off implementation state without re-exploring the project (cca8ffb)

## [0.6.0] - 2026-11-29

### Features

- **AIP-486:** Generate isolated harness improvement candidates (c1f5672)
- **AIP-485:** Detect recurring problems and generate improvement hypotheses (c1e8229)
- Updated target recovery (3e2264e)
- **AIP-484:** Add improvement settings and persistent state (7091fbe)
- Updated build warnings (1594ea6)
- **AIP-494:** Select the target delivery branch in task forms (cf67d19)
- Updated chunk split (fc84775)
- Added codex dashboard (alpha) (ef857dc)
- Updated probes (11e2449)
- Updated observers (91ea986)
- **AIP-481:** Improve editor focus and add headings, horizontal rules and linked task mentions (8bbb46d)
- **AIP-492:** Add pinned provider badges to run cards (ec72b5a)
- **AIP-477:** Bound harness probes and require paired evidence (0749c92)
- Added review cycle (d15e218)
- **AIP-479:** Add visual markdown task editor with source editing and diagrams (880d73b)
- Updated review stage (6fb7b89)
- **AIP-478:** Add auto-delivery to target branches (7e3a37d)
- **AIP-474:** Add contrast probes of pipeline variants (850043d)
- **AIP-475:** Add probe runs with an alternative harness on the same input (3e437b6)
- **AIP-462:** Commit split results to the run ref and deliver them with groups (e6d56d9)
- **AIP-472:** Add specialist lesson format and storage in aip state (61919e1)
- **AIP-471:** Add conflicts, usage and review rounds to lessons signal (1ef9feb)
- **AIP-470:** Add lessons from earlier runs to specialist attempts (9f9f493)
- Updated force provider switch in ru (99acf74)
- Update swarm consistently launch (7810d5c)
- **AIP-467:** Clean run worktree and refs on task removal, add clean action (13f89a8)
- **AIP-464:** Add signed inbound service-registry events with pipeline rules (3ca29b0)

### Fixes

- **AIP-498:** Preserve unrelated staged changes in commit delivery (14d24f0)
- **AIP-496:** Show progress while starting a queued task (9b23229)
- **AIP-495:** Make the editor surface fill its field (6cb50fa)
- **AIP-493:** Use project delivery settings in task creation form (305f680)
- **AIP-480:** Preserve provider model role references in chains (e9f8d45)
- **AIP-473:** Warn in the attempt log when lessons are cut by the limit (1d17755)
- **AIP-468:** Clamp chart tooltip position to prevent horizontal page scroll (086ba41)

### Documentation

- **AIP-499:** Update readme for the current project (58cd840)
- **AIP-476:** Document harness comparison criteria (29720a9)

### Other

- **build:** Bump version (39330e1)
- **AIP-491:** Сессии и последовательные раунды ревью (adb233d)

## [0.5.0] - 2026-11-21

### Features

- **AIP-460:** Show project color dot in queue project filter (9f38730)
- **AIP-458:** Add default provider for global and project scope (397b3a5)
- **AIP-457:** Move attachments below task body and default editor to md (a136c18)
- **AIP-455:** Make allowed_users optional and suggest recent senders (d26b3ff)
- **AIP-454:** Add integrations catalog with per-kind pages (c8a4a46)
- **AIP-453:** Add human-readable labels to integrations panel (c160f61)
- **AIP-451:** Move integrations to settings with tabs for hooks and services (0e3ef19)
- Updated double tasks (fe77978)
- **AIP-449:** Link aip projects to service registry projects (358091a)
- **AIP-448:** Add registry skill refs, pinning and skills command (108aa54)
- **AIP-431:** Add outgoing webhooks notification channel (dd903bf)
- **AIP-447:** Add service-registry connection integration (1273370)
- **AIP-430:** Add slack bot notifications adapter (acdbc3a)
- **AIP-445:** Add notifications feature and telegram bot adapter (ffb3313)
- **AIP-443:** Add remote push and branch-mode delivery (a5ef204)
- **AIP-442:** Add author stats, author filters and panel author display (10373c6)
- **AIP-441:** Add ABAC access feature with presets, access.yaml and guards (cd472c7)
- **AIP-440:** Implement authorship and audit log (62e9e7b)
- **AIP-439:** Add saml sso login with replay protection (97dbf10)
- Moved events to ws (8946b02)
- **AIP-438:** Add oidc sso login keyed by iss and sub (7b49dd2)
- **AIP-444:** Lay out runtimes settings like swarm providers (e97fb8e)
- **AIP-437:** Add server mode with user accounts, tokens and remote CLI/MCP over HTTP (b6fadaf)
- **AIP-406:** Add connection registry, secret storage and inbound event ports (14c1233)
- **AIP-436:** Make skip steps a select in create task form (3e6e7af)
- **AIP-435:** Show all projects' pipelines read-only in panel (0922fb4)
- **AIP-434:** Make skip steps a multiselect in task form (bd843d9)

### Fixes

- **AIP-465:** Make project-scope settings read-only unless overridden (b5b733c)
- **AIP-466:** Take single group name and slug from run title (3dd47eb)
- **AIP-461:** Show project select only for all projects (b801367)
- **AIP-459:** Show global queue note instead of endless skeleton (01719ee)
- **AIP-456:** Keep action errors visible on integrations page (7011747)
- Restore the check gate (86c1df1)
- **AIP-446:** Stack project level label under name in config picker (537ed10)
- **cli:** Print the queue of a daemon that sends no author (21a9258)
- **AIP-433:** Hide level toggle in all-projects specialist preview (6c88fc2)

### Other

- **tests:** Fix races in e2e tests and the fake agent (1fd945f)
- **test:** Update flaks (f4a4439)
- **build:** Update changelog (758856e)
- **tests:** Update crashed test (95ff808)
- **build:** Bump version (8838c91)

## [0.4.0] - 2026-11-17

### Features

- Updated global spec view (9267b3b)
- **AIP-423:** Allow dismissing returned run notice and keep its own task (937f16c)
- Take the commit message from the author's reply when it sends no report (45dc677)
- **AIP-428:** Polish task creation form and properties sidebar (3ad9a44)
- **AIP-425:** Remove beta badge from observers menu (3db42ce)
- **AIP-421:** Group specialists and pipelines by project in all-projects view (45dc6e4)
- Task num to delivery payload (9271207)
- Updated providers and make swarm page (03082b7)
- Added providers (0430c4d)
- Added bulk tags remove method (8c454d1)
- Added more runtimes - codex, kilo, cline, copilot (eb10c0a)
- Added change tier by_provider to task (1baf630)
- Added tier by_provider to task (9c69959)
- Added tier by_provider (aed1ea8)
- Normalized tests locales (6950341)

### Fixes

- Updated broken test (cb4473b)
- **AIP-424:** Allow editing blocked-by link of returned task (ec59901)
- **AIP-432:** Trim all-projects specialists list and restore config preview (55d0140)
- **AIP-422:** Add back button to providers page (9f573c9)
- **AIP-414:** Match all selected tags in take filter (7850a2f)

### Changes

- **AIP-427:** Tidy provider page and drop duplicate label (ad6aa5e)

### Other

- **build:** Bump version (ec2e5b9)

## [0.3.1] - 2026-11-16

### Features

- Updated runtime pool (403c11f)
- Updated tag prj color in global queue (330b6cf)
- Moved hotkeys to ctrl (3d1244b)

### Other

- **build:** Bump version (da02e2a)

## [0.3.0] - 2026-11-15

### Features

- Updated global queue (025c83e)
- Added runtime pools, updated stats (3e8204f)
- Added relations for tasks in web ui (61e7c06)
- Added relations for tasks (fbd9e29)
- Updated global queue view (1e9e578)
- Updated form for cross task (0d739aa)
- Removed tokens cost (6243ec3)
- Added names to stats (23eb003)
- Added global queue and cross project tasks (21db479)
- Added runtime configuration (998a851)
- Added attaches to task (e02cc2c)
- Added full size new task page (9247cbf)
- Added segmentation by models to stats (a216d26)
- Added script highlight (8a0e5f0)
- Added pipeline variant (e6f5039)

### Fixes

- Updated variant on task change (e1966f4)

### Other

- **build:** Bump version (c10f879)

## [0.2.1] - 2026-11-13

### Features

- Added queue filters for runs (ee9ef76)
- Added mcp servers for agents (isolated env) (740d6da)
- Removed unnecessary buttons in runs (f8cb498)
- Added cancel auto delivery on run (9b57d86)

### Fixes

- Added deny for observer repair failed runs (939c47a)
- Removed bug with sticky block in stats (63906d1)

### Build and CI

- Bump version (6239ef0)

## [0.2.0] - 2026-11-12

### Features

- Updated tests (4fbf566)
- Updated follow button (d0322a0)
- Labeled slugs (fe2aa34)
- Added follow button (3dedd83)
- Updated query for runs load (30276d4)
- Added spec name everywhere (1c1ac54)
- Added mcp run show tool (605e485)
- Added enable flag for runtimes (9413d24)
- Added model list load in select (f8714b3)
- Added stage status and deny edit system stage from project (6e4a88d)
- Added stats dashboard (alpha) (4fda952)
- Added stage on run uncompleted status (9a47683)
- Removed prj delete button (f394ff4)
- Init stats (b8e56da)
- Moved topology to pipeline (36b97e8)
- Updated header menu (cf96b60)
- Updated actions view (a806212)
- Updated pipeline scheme (c88141b)
- Added network settings and cmd multi support (dd85b49)
- Updated filters (2287670)
- Disallow human auto answers for direct mode (c634eeb)

### Fixes

- Updated status display in queue (bad65a4)
- Removed space between headers in background procs (8ea8ca4)
- Updated stats link (e94c197)
- Updated chain select in observer (7744e54)

### Other

- Updated changelog and release arch name (0597f38)

## [0.1.0] - 2026-11-10

### Features

- History updated (ad2cccc)
- Added observer history (f9c43d4)
- Added project controls (7a1708a)
- Updated tokens calc (7ee4166)
- Added runtime chains (f2d66a2)
- Added agy runtime (010b908)
- Updated tests (b38123e)
- Small refactoring (pt 5) (78cfe52)
- Small refactoring (pt 4) (87dedd1)
- Small refactoring (pt 3) (8e70411)
- Small refactoring (pt 2) (7e343a6)
- Small refactoring (ecb7587)
- Updated pipeline and notifications (8473d51)
- Added observer, actions in pipe, (60af33c)
- Updated pipeline import, added tags for pipelines, updated ui for tasks and queue (e70234f)
- Updated run filters (687b88f)
- Added mcp to specialist (c8f4980)
- Added stop demon only, changed max executor logic, updated tags, added artifacts and other (7a17050)
- Updated delivery mark (d8a8c13)
- Show time for msg in journal (17f1aeb)
- Updated background procs (3a2f1c4)
- Added diff show and spec data (06b3567)
- Updated tests for ci (cbd3fc5)
- Updated test and cli (c4f3cbb)
- Updated test (707b35b)
- Added attempts for questions (532d599)
- Added parent link for tasks (b7354e1)
- Updated cancel task (ab1ce21)
- Updated auto-answer and freeze (6eebcc1)
- Added auto-answer (7822ad8)
- Added freeze mode (83bde98)
- Updated task list (d9912b1)
- Added pause and updated settings page (72255bd)
- Speed up tests (#1) (e4198bd)
- Updated ui (5845fbc)
- Updated settings page, added proc list to footer (f8dfc5e)
- Added retry button for task with fresh state (81b49c6)
- Added support for cancel broken task (8ae615c)
- Redesigned steps skip (3f17b06)
- Updated task open by id (1a172fc)
- Added task num, settings page (5d1f27b)
- Updated footer (fba4b83)
- Updated task create (bd24c9f)
- Added runtime settings (cdf79c8)
- Task removed from run list if task was requeue (c708146)
- Speed up tests (aaea514)
- Removed from run list queue texts (2eab195)
- Added skip stage btn (072ac92)
- Added usage info and wait status for stage (351dba8)
- Queue task can skip now, ui improved (77fb95b)
- Updated queue settings (bccef87)
- Added system stages (7bc320e)
- Updated queue related task name (6a4d68e)
- Updated ui for task type (083de3b)
- Updated run log for progress msg (4aafbc7)
- Move settings queue to left side and added autopilot and skip stages (e9b7b55)
- Ui updated (d6e3449)
- Added queue relations (0c260d6)
- Added task progress by step (c18cf6d)
- Updated queue (cd1b8b4)
- Added install and tags (7b11362)

### Fixes

- Updated release wf (72f2471)
- Updated release script (97336ce)
- Updated skip step in ui (6fe81e8)
- Updated test (a674dca)
- Cost now shop up too (8b8b8bb)
- Updated cancel on limit and added ability to return in queue (7cadb62)
- Updated long resovle from endless checks (eb589d6)

### Other

- **ci:** Added gh workflow and changelog (99c573b)
- **docs:** Renew docs (4c1888c)
- Init (116ba4f)
