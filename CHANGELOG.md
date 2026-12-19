# Changelog

Every notable change of aip. Sections are written by `scripts/changelog.sh` from the
Conventional Commits between release tags; the release on GitHub carries the section of its tag.
The versions follow [Semantic Versioning](https://semver.org/).

## [0.7.2] - 2026-12-19

### Fixes

- **providers:** Inherit Pi role models and populate chain model picker ([cd69b68](https://github.com/hoknie/ai-pipeline/commit/cd69b68332cc1422eebc5347c130bfecc545a123))

### Other

- **docs:** Changelog updated ([9e8ffd0](https://github.com/hoknie/ai-pipeline/commit/9e8ffd09a6cf1824ada4a91284ad3454cf3ce202))
- Create LICENSE ([bd928c4](https://github.com/hoknie/ai-pipeline/commit/bd928c4ef0fd4319c5eb622232d4d052d0e983ab))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/205356b4e92c2c9636bd06f0acd24d8f02ef2b82...HEAD)

## [0.7.1] - 2026-12-19

### Features

- **runs:** Gate code reviews on TypeScript checks before QA ([23a1f84](https://github.com/hoknie/ai-pipeline/commit/23a1f842451e706331182e6f9a4169aededac711))
- **tests:** Updated test for time purpose ([5030b74](https://github.com/hoknie/ai-pipeline/commit/5030b74d4795206c0d7eaa50cd77013d203baf5f))
- **docs:** Changelog updated ([693fd12](https://github.com/hoknie/ai-pipeline/commit/693fd120db6ee447ded04b871943f26ef5a0cd24))
- **docs:** Updated ([579c17d](https://github.com/hoknie/ai-pipeline/commit/579c17d39f0dbf0f2eb51565ac6a88260e570f34))
- Streamline managed review cycles, improve Pi token accounting and automate QA verification ([ea08f22](https://github.com/hoknie/ai-pipeline/commit/ea08f2235dd601b9ec6184b9fa8e67899088b43d))
- **AIP-508:** Escalate individual repair attempts without switching the entire run ([d85dc8c](https://github.com/hoknie/ai-pipeline/commit/d85dc8c9906b6525996dff7f4dae54dff17b7072))
- Updated guidance ([baf79b0](https://github.com/hoknie/ai-pipeline/commit/baf79b0acd5e9abdc7302802cb2b239fb933cda6))
- Ui fixes and updates ([f3924b3](https://github.com/hoknie/ai-pipeline/commit/f3924b318e918b50ce396480ed3c730ae2319cb0))
- **AIP-507:** Added attempt observe ([f19119c](https://github.com/hoknie/ai-pipeline/commit/f19119c77b66f34af062de505693e4071c404fac))
- Ui updates ([c5f1cc5](https://github.com/hoknie/ai-pipeline/commit/c5f1cc5c3ca31594b9b9759cd9aea029a7badcb3))
- **AIP-506:** Add attempt timing and progress observability ([8b333c3](https://github.com/hoknie/ai-pipeline/commit/8b333c3593eaedb9155449a544d140795d6eb2b2))
- **AIP-505:** Add sequential execution of structured plan units ([4be1d5f](https://github.com/hoknie/ai-pipeline/commit/4be1d5f81aa849c092404f2e9ad288aa76ae3c83))
- **AIP-516:** Display artifacts and images in a modal ([240a794](https://github.com/hoknie/ai-pipeline/commit/240a7946dd83cb20012d40799b89533c75efff5c))
- **AIP-513:** Added continue after timeout ([8fb91e7](https://github.com/hoknie/ai-pipeline/commit/8fb91e7a093a23ca678c326d808d9c0dd9677f4d))
- **AIP-515:** Gate improvements behind a feature flag ([05dddfc](https://github.com/hoknie/ai-pipeline/commit/05dddfc072af2b9d9ca7fbe845112e6782be9ce4))
- Added worker checks ([e83f498](https://github.com/hoknie/ai-pipeline/commit/e83f4989e5f650890a948ce67c2db03deeb78f5f))
- **AIP-514:** Add experimental feature flags ([613e7f6](https://github.com/hoknie/ai-pipeline/commit/613e7f6b9717609d5d0c6a207c85974eb72b3eea))
- **AIP-512:** Add single-unit write admission and persistent budget ([8d6fa35](https://github.com/hoknie/ai-pipeline/commit/8d6fa35a7a1eb1a5743e433a8d1854954a87a65c))
- **AIP-489:** Add improvement settings and dashboard ([bcaf1b7](https://github.com/hoknie/ai-pipeline/commit/bcaf1b7d854af692f29bd94bf2867de6cd2472d5))
- **AIP-488:** Add human decisions for improvement proposals ([8bccfef](https://github.com/hoknie/ai-pipeline/commit/8bccfef6b53412acf967fba3b08a89fa7b968427))
- **AIP-502:** Add managed checks with receipts and retained output ([387ce4d](https://github.com/hoknie/ai-pipeline/commit/387ce4d32265c41ff33556bfeca1a2317995e577))
- **AIP-501:** Add verification receipts and freshness tracking ([4758bdf](https://github.com/hoknie/ai-pipeline/commit/4758bdf176f39aed0e54b0e0b624961279ac8eea))

### Fixes

- Updated tests perf ([e24637e](https://github.com/hoknie/ai-pipeline/commit/e24637ed6ae878919c5daa008037f7332faeeae9))
- Updated improve link ([c3d4b1d](https://github.com/hoknie/ai-pipeline/commit/c3d4b1d6076f1200eb37550de652b8231352c68a))
- Removed useless block ([746ac21](https://github.com/hoknie/ai-pipeline/commit/746ac2172fb15568a6591430ce2c889ba833659e))

### Tests

- **runs:** Expand managed implementation coverage and fix verification input types ([901201c](https://github.com/hoknie/ai-pipeline/commit/901201c8d40fe7be0c8d3dc17e1880ff6e2c0c5d))
- **AIP-490:** Cover and document the harness improvements lifecycle ([af770f5](https://github.com/hoknie/ai-pipeline/commit/af770f5ddd5864c729ada38074c1c4e76b5abb8b))

### Other

- **build:** Bump version ([205356b](https://github.com/hoknie/ai-pipeline/commit/205356b4e92c2c9636bd06f0acd24d8f02ef2b82))
- **ci:** Fix error output ([f0dcb4f](https://github.com/hoknie/ai-pipeline/commit/f0dcb4fc70a7d7a204af88edcbf179b8b5c99107))
- **docs:** Changelog updated ([0bd2de2](https://github.com/hoknie/ai-pipeline/commit/0bd2de2a064d4b11f0d85d21292426b6cac7a6ad))
- Updated specialists ([3d73095](https://github.com/hoknie/ai-pipeline/commit/3d73095d66e5bf4467b39eb2bd3fae55296896a0))
- **AIP-503:** Hand off implementation state without re-exploring the project ([cca8ffb](https://github.com/hoknie/ai-pipeline/commit/cca8ffbc6d679fdeaec52732c51da4abcecdb6d5))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.6.0...205356b4e92c2c9636bd06f0acd24d8f02ef2b82)

## [0.6.0] - 2026-11-29

### Features

- **AIP-486:** Generate isolated harness improvement candidates ([c1f5672](https://github.com/hoknie/ai-pipeline/commit/c1f56726a0b581bec7bc9eb31f930a40c34e84cf))
- **AIP-485:** Detect recurring problems and generate improvement hypotheses ([c1e8229](https://github.com/hoknie/ai-pipeline/commit/c1e82295876e51e8466d318b030ed6f67aee36fd))
- Updated target recovery ([3e2264e](https://github.com/hoknie/ai-pipeline/commit/3e2264e5c07dd58a0c268fd1f254e93b3e940333))
- **AIP-484:** Add improvement settings and persistent state ([7091fbe](https://github.com/hoknie/ai-pipeline/commit/7091fbedc7c0de516bca73f5107153155d48e025))
- Updated build warnings ([1594ea6](https://github.com/hoknie/ai-pipeline/commit/1594ea65c1d24dd53f5a09e0ae7c69d0073ab90d))
- **AIP-494:** Select the target delivery branch in task forms ([cf67d19](https://github.com/hoknie/ai-pipeline/commit/cf67d197d3437037a3b09ba4449b861e5ac8e1dc))
- Updated chunk split ([fc84775](https://github.com/hoknie/ai-pipeline/commit/fc8477561cb5258ec1d0c9be4d371bd900524047))
- Added codex dashboard (alpha) ([ef857dc](https://github.com/hoknie/ai-pipeline/commit/ef857dccb107c3f0811d27bcafe9cf8d104e0b92))
- Updated probes ([11e2449](https://github.com/hoknie/ai-pipeline/commit/11e2449436391d33fda0c2abfa8f934b12c98c22))
- Updated observers ([91ea986](https://github.com/hoknie/ai-pipeline/commit/91ea9867ea7d55cec0796eb44801d88895d8ddeb))
- **AIP-481:** Improve editor focus and add headings, horizontal rules and linked task mentions ([8bbb46d](https://github.com/hoknie/ai-pipeline/commit/8bbb46d0d720ece155e288782b04a827703eb599))
- **AIP-492:** Add pinned provider badges to run cards ([ec72b5a](https://github.com/hoknie/ai-pipeline/commit/ec72b5a597cc91d51eed88d4a4daa4b16d9c3f47))
- **AIP-477:** Bound harness probes and require paired evidence ([0749c92](https://github.com/hoknie/ai-pipeline/commit/0749c921df0b41ea7b86f2c287d62efda714a3c2))
- Added review cycle ([d15e218](https://github.com/hoknie/ai-pipeline/commit/d15e2184681715e533d3fd625654d2e6fa5685dd))
- **AIP-479:** Add visual markdown task editor with source editing and diagrams ([880d73b](https://github.com/hoknie/ai-pipeline/commit/880d73b393043ca37d9fd87a749f1e9c21f0bafd))
- Updated review stage ([6fb7b89](https://github.com/hoknie/ai-pipeline/commit/6fb7b8999210d224fabe1abc2d082334d669756e))
- **AIP-478:** Add auto-delivery to target branches ([7e3a37d](https://github.com/hoknie/ai-pipeline/commit/7e3a37d8a307d67a50139cb184eb7111c4f8dd98))
- **AIP-474:** Add contrast probes of pipeline variants ([850043d](https://github.com/hoknie/ai-pipeline/commit/850043dbd01f03532ebfced235798fe856166f79))
- **AIP-475:** Add probe runs with an alternative harness on the same input ([3e437b6](https://github.com/hoknie/ai-pipeline/commit/3e437b65d65214d1e102c2bae1d8a47dd4a5f31c))
- **AIP-462:** Commit split results to the run ref and deliver them with groups ([e6d56d9](https://github.com/hoknie/ai-pipeline/commit/e6d56d9be8e605dc48e801c63838a405a8f8ffc9))
- **AIP-472:** Add specialist lesson format and storage in aip state ([61919e1](https://github.com/hoknie/ai-pipeline/commit/61919e1dc18d76c579e7643dd6a7a4168f4342e8))
- **AIP-471:** Add conflicts, usage and review rounds to lessons signal ([1ef9feb](https://github.com/hoknie/ai-pipeline/commit/1ef9feb3c8438e5607baa42eb844ab4a2d012694))
- **AIP-470:** Add lessons from earlier runs to specialist attempts ([9f9f493](https://github.com/hoknie/ai-pipeline/commit/9f9f49381b865008bfeae76e33fa68e617dfe4b7))
- Updated force provider switch in ru ([99acf74](https://github.com/hoknie/ai-pipeline/commit/99acf74fc0158cc938f73c784c0fee745016d2b0))
- Update swarm consistently launch ([7810d5c](https://github.com/hoknie/ai-pipeline/commit/7810d5c72e546c217df42037aaeda5d2ad5ffdc7))
- **AIP-467:** Clean run worktree and refs on task removal, add clean action ([13f89a8](https://github.com/hoknie/ai-pipeline/commit/13f89a819d498324dbfa610437fb4931944519cd))
- **AIP-464:** Add signed inbound service-registry events with pipeline rules ([3ca29b0](https://github.com/hoknie/ai-pipeline/commit/3ca29b082b2e4aa072ed522d6a41899952d7ee91))

### Fixes

- **AIP-498:** Preserve unrelated staged changes in commit delivery ([14d24f0](https://github.com/hoknie/ai-pipeline/commit/14d24f0f30e1fe81a290391c8f70606378d9f3cc))
- **AIP-496:** Show progress while starting a queued task ([9b23229](https://github.com/hoknie/ai-pipeline/commit/9b23229ff008cdda2ff9b4e3629959141a75152a))
- **AIP-495:** Make the editor surface fill its field ([6cb50fa](https://github.com/hoknie/ai-pipeline/commit/6cb50fa05af3214325a2419bc8cb6df45e272c9f))
- **AIP-493:** Use project delivery settings in task creation form ([305f680](https://github.com/hoknie/ai-pipeline/commit/305f6806b606697e57719cfd6b5eae9f08847f61))
- **AIP-480:** Preserve provider model role references in chains ([e9f8d45](https://github.com/hoknie/ai-pipeline/commit/e9f8d45b600ef13f87fcff5982112c93129ffa17))
- **AIP-473:** Warn in the attempt log when lessons are cut by the limit ([1d17755](https://github.com/hoknie/ai-pipeline/commit/1d17755fb4b33000b012618b55f545b8f1ef51c8))
- **AIP-468:** Clamp chart tooltip position to prevent horizontal page scroll ([086ba41](https://github.com/hoknie/ai-pipeline/commit/086ba4142be37ef122ff86b16fdc37c7efe23bb5))

### Documentation

- **AIP-499:** Update readme for the current project ([58cd840](https://github.com/hoknie/ai-pipeline/commit/58cd840695fe97f45d95d5e32f5260fcca487107))
- **AIP-476:** Document harness comparison criteria ([29720a9](https://github.com/hoknie/ai-pipeline/commit/29720a9e5e96f48518b584de7d3ea318bcda2b2d))

### Other

- **build:** Bump version ([39330e1](https://github.com/hoknie/ai-pipeline/commit/39330e10857a1b023b3802a483d7cfcae27790be))
- **AIP-491:** Сессии и последовательные раунды ревью ([adb233d](https://github.com/hoknie/ai-pipeline/commit/adb233d6b406f0501317af26949e8e68ca413111))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.5.0...v0.6.0)

## [0.5.0] - 2026-11-21

### Features

- **AIP-460:** Show project color dot in queue project filter ([9f38730](https://github.com/hoknie/ai-pipeline/commit/9f387300b1aee0d91bea2bbac8129b1285b804f8))
- **AIP-458:** Add default provider for global and project scope ([397b3a5](https://github.com/hoknie/ai-pipeline/commit/397b3a51a07cca6c48b3a62b136de60c97e63ba2))
- **AIP-457:** Move attachments below task body and default editor to md ([a136c18](https://github.com/hoknie/ai-pipeline/commit/a136c18a4c5d974244ff43d6e7d39ec4b56d5e3c))
- **AIP-455:** Make allowed_users optional and suggest recent senders ([d26b3ff](https://github.com/hoknie/ai-pipeline/commit/d26b3ff2f6444d1793483cd7c7fe4f45d5189c2f))
- **AIP-454:** Add integrations catalog with per-kind pages ([c8a4a46](https://github.com/hoknie/ai-pipeline/commit/c8a4a46178d644d7db59a4540dfa9c6ff27602ba))
- **AIP-453:** Add human-readable labels to integrations panel ([c160f61](https://github.com/hoknie/ai-pipeline/commit/c160f61c00af6bf6561ce8a16a8937d1cfa7457b))
- **AIP-451:** Move integrations to settings with tabs for hooks and services ([0e3ef19](https://github.com/hoknie/ai-pipeline/commit/0e3ef197363c76610aa242710809d029be738e42))
- Updated double tasks ([fe77978](https://github.com/hoknie/ai-pipeline/commit/fe77978319effcdb321b8863966c5b5f46cc9f0f))
- **AIP-449:** Link aip projects to service registry projects ([358091a](https://github.com/hoknie/ai-pipeline/commit/358091a3ee1da6435b73ae9b2cbd7c3f909ac0de))
- **AIP-448:** Add registry skill refs, pinning and skills command ([108aa54](https://github.com/hoknie/ai-pipeline/commit/108aa5413fea92fad345764516f8a936feea7e1d))
- **AIP-431:** Add outgoing webhooks notification channel ([dd903bf](https://github.com/hoknie/ai-pipeline/commit/dd903bfc5c6138ffd867f258d4c997843dbe98da))
- **AIP-447:** Add service-registry connection integration ([1273370](https://github.com/hoknie/ai-pipeline/commit/1273370cd6611fd9cd1f90c59fcae4270ab5872c))
- **AIP-430:** Add slack bot notifications adapter ([acdbc3a](https://github.com/hoknie/ai-pipeline/commit/acdbc3a3270dfd67da2ac3d5b153d9ee79bb12f2))
- **AIP-445:** Add notifications feature and telegram bot adapter ([ffb3313](https://github.com/hoknie/ai-pipeline/commit/ffb33132fac2d973feea50a410868cf93cc01080))
- **AIP-443:** Add remote push and branch-mode delivery ([a5ef204](https://github.com/hoknie/ai-pipeline/commit/a5ef204154a77e91756e33e6a20c0aa62b9b9c71))
- **AIP-442:** Add author stats, author filters and panel author display ([10373c6](https://github.com/hoknie/ai-pipeline/commit/10373c6bd2b9c4c4d6aec9db889113d8f8eef20b))
- **AIP-441:** Add ABAC access feature with presets, access.yaml and guards ([cd472c7](https://github.com/hoknie/ai-pipeline/commit/cd472c74a56167ce3e34a847a8a8f10e45d83713))
- **AIP-440:** Implement authorship and audit log ([62e9e7b](https://github.com/hoknie/ai-pipeline/commit/62e9e7bf85ac4a1e397917475df0b36204ddff89))
- **AIP-439:** Add saml sso login with replay protection ([97dbf10](https://github.com/hoknie/ai-pipeline/commit/97dbf10cf9a9a6e69a52e08be419d0f82e9f756c))
- Moved events to ws ([8946b02](https://github.com/hoknie/ai-pipeline/commit/8946b025d4a24287394715107cf6926d82306b32))
- **AIP-438:** Add oidc sso login keyed by iss and sub ([7b49dd2](https://github.com/hoknie/ai-pipeline/commit/7b49dd21eb8f614f82f081c2615427434953137c))
- **AIP-444:** Lay out runtimes settings like swarm providers ([e97fb8e](https://github.com/hoknie/ai-pipeline/commit/e97fb8eda384cdf1a32ee6e26eb3753f19d8e993))
- **AIP-437:** Add server mode with user accounts, tokens and remote CLI/MCP over HTTP ([b6fadaf](https://github.com/hoknie/ai-pipeline/commit/b6fadaf9ab5796686a263f10ae3415e964b48f1f))
- **AIP-406:** Add connection registry, secret storage and inbound event ports ([14c1233](https://github.com/hoknie/ai-pipeline/commit/14c1233ef32589d3ea12988afd58fd70a7c11ea4))
- **AIP-436:** Make skip steps a select in create task form ([3e6e7af](https://github.com/hoknie/ai-pipeline/commit/3e6e7aff332f8af37c3382fa59e2a8a314765cd3))
- **AIP-435:** Show all projects' pipelines read-only in panel ([0922fb4](https://github.com/hoknie/ai-pipeline/commit/0922fb426fe30b33377ab0a96bed9cdc995c5122))
- **AIP-434:** Make skip steps a multiselect in task form ([bd843d9](https://github.com/hoknie/ai-pipeline/commit/bd843d9ddbb7f63a92ad3b25e4c0a78925460601))

### Fixes

- **AIP-465:** Make project-scope settings read-only unless overridden ([b5b733c](https://github.com/hoknie/ai-pipeline/commit/b5b733c61ffc60ae407d6e7af8e40b85b93ae61b))
- **AIP-466:** Take single group name and slug from run title ([3dd47eb](https://github.com/hoknie/ai-pipeline/commit/3dd47eb0976feaa49b8afb5ce42131fbadd348e9))
- **AIP-461:** Show project select only for all projects ([b801367](https://github.com/hoknie/ai-pipeline/commit/b801367d5110988c9c24b2253c262e8638f2f518))
- **AIP-459:** Show global queue note instead of endless skeleton ([01719ee](https://github.com/hoknie/ai-pipeline/commit/01719eebc2f75808b90594b1015efea5937665ed))
- **AIP-456:** Keep action errors visible on integrations page ([7011747](https://github.com/hoknie/ai-pipeline/commit/701174700f62d6fa38c8be982428c0dcbccea395))
- Restore the check gate ([86c1df1](https://github.com/hoknie/ai-pipeline/commit/86c1df1b50f18ad76532e907e25e520dd7d0e17f))
- **AIP-446:** Stack project level label under name in config picker ([537ed10](https://github.com/hoknie/ai-pipeline/commit/537ed10c44d4a5be7784431b8165940ebb67d588))
- **cli:** Print the queue of a daemon that sends no author ([21a9258](https://github.com/hoknie/ai-pipeline/commit/21a9258930ef33a8364c3d362d4c3a1178135f9f))
- **AIP-433:** Hide level toggle in all-projects specialist preview ([6c88fc2](https://github.com/hoknie/ai-pipeline/commit/6c88fc243d77a8e979aa31d0b0ed6aef951b7dfd))

### Other

- **tests:** Fix races in e2e tests and the fake agent ([1fd945f](https://github.com/hoknie/ai-pipeline/commit/1fd945f9eb4abacb9b5a155d6a90efd731cc6cfe))
- **test:** Update flaks ([f4a4439](https://github.com/hoknie/ai-pipeline/commit/f4a443996b3b3bb1c9e85d11c58332674680ee9e))
- **build:** Update changelog ([758856e](https://github.com/hoknie/ai-pipeline/commit/758856edca130cba54ffa71edcaedbc55b4e5275))
- **tests:** Update crashed test ([95ff808](https://github.com/hoknie/ai-pipeline/commit/95ff8080926a74970abd2fb32af011de27c14778))
- **build:** Bump version ([8838c91](https://github.com/hoknie/ai-pipeline/commit/8838c914ea0789336a48608065431b2725f072c9))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.4.0...v0.5.0)

## [0.4.0] - 2026-11-17

### Features

- Updated global spec view ([9267b3b](https://github.com/hoknie/ai-pipeline/commit/9267b3bf0fbf1a85b2de3d7f8652f692df45a092))
- **AIP-423:** Allow dismissing returned run notice and keep its own task ([937f16c](https://github.com/hoknie/ai-pipeline/commit/937f16cbb279bdff4dd1873bae866502b645f1b5))
- Take the commit message from the author's reply when it sends no report ([45dc677](https://github.com/hoknie/ai-pipeline/commit/45dc677c04059087af8c3850a8debdba21012a39))
- **AIP-428:** Polish task creation form and properties sidebar ([3ad9a44](https://github.com/hoknie/ai-pipeline/commit/3ad9a44dc03398cd446f5eda219a1f47828d1a2f))
- **AIP-425:** Remove beta badge from observers menu ([3db42ce](https://github.com/hoknie/ai-pipeline/commit/3db42cec14b21a844b01c68e5878edd91c67fdb4))
- **AIP-421:** Group specialists and pipelines by project in all-projects view ([45dc6e4](https://github.com/hoknie/ai-pipeline/commit/45dc6e42b99550965593c4f198edfb3a75934a74))
- Task num to delivery payload ([9271207](https://github.com/hoknie/ai-pipeline/commit/92712071aa5c73b35bd4b65f5034a9de02e6f2fd))
- Updated providers and make swarm page ([03082b7](https://github.com/hoknie/ai-pipeline/commit/03082b7378de3e2b3ed256e0e364a3f856d39f86))
- Added providers ([0430c4d](https://github.com/hoknie/ai-pipeline/commit/0430c4d0a08e1dd3847439090a66a0fa2dc235c8))
- Added bulk tags remove method ([8c454d1](https://github.com/hoknie/ai-pipeline/commit/8c454d16800ed22f58ae268e86f94141e6be5082))
- Added more runtimes - codex, kilo, cline, copilot ([eb10c0a](https://github.com/hoknie/ai-pipeline/commit/eb10c0a7e1ea6cbfd8b99be69901fa4a825719d4))
- Added change tier by_provider to task ([1baf630](https://github.com/hoknie/ai-pipeline/commit/1baf630a246cf81cfd81e376bb5f59e9630a9d0e))
- Added tier by_provider to task ([9c69959](https://github.com/hoknie/ai-pipeline/commit/9c69959988c64ba24de22ce41dc0e82f1826bf98))
- Added tier by_provider ([aed1ea8](https://github.com/hoknie/ai-pipeline/commit/aed1ea86c79313ba766fb4173639b6b3e5c50030))
- Normalized tests locales ([6950341](https://github.com/hoknie/ai-pipeline/commit/69503416968de4c6f97f5ec038c6939d0b569990))

### Fixes

- Updated broken test ([cb4473b](https://github.com/hoknie/ai-pipeline/commit/cb4473b53429c4120ef9ca5475546f2e274892c2))
- **AIP-424:** Allow editing blocked-by link of returned task ([ec59901](https://github.com/hoknie/ai-pipeline/commit/ec5990170b0fa2160780b3842677e2a8b8afe3f3))
- **AIP-432:** Trim all-projects specialists list and restore config preview ([55d0140](https://github.com/hoknie/ai-pipeline/commit/55d014074927c57c089dcead238cc099fd189e6a))
- **AIP-422:** Add back button to providers page ([9f573c9](https://github.com/hoknie/ai-pipeline/commit/9f573c9cc823f6aab58b769fca8f91db9e9d1405))
- **AIP-414:** Match all selected tags in take filter ([7850a2f](https://github.com/hoknie/ai-pipeline/commit/7850a2f6baeb97f747cb1a3803ec30aca31d307e))

### Changes

- **AIP-427:** Tidy provider page and drop duplicate label ([ad6aa5e](https://github.com/hoknie/ai-pipeline/commit/ad6aa5e0b1322387554165379b6c043901637f56))

### Other

- **build:** Bump version ([ec2e5b9](https://github.com/hoknie/ai-pipeline/commit/ec2e5b9acef91268432bf40fd6d67bdc70bf2a5c))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.3.1...v0.4.0)

## [0.3.1] - 2026-11-16

### Features

- Updated runtime pool ([403c11f](https://github.com/hoknie/ai-pipeline/commit/403c11f96f4dda59917c312dbbba06d554ca771e))
- Updated tag prj color in global queue ([330b6cf](https://github.com/hoknie/ai-pipeline/commit/330b6cf31bfc22c28a63178ddd4ec3d0b42f0a60))
- Moved hotkeys to ctrl ([3d1244b](https://github.com/hoknie/ai-pipeline/commit/3d1244bf9af67d0c72387037e8196782dc015f75))

### Other

- **build:** Bump version ([da02e2a](https://github.com/hoknie/ai-pipeline/commit/da02e2a8b5ed4b2eaa0ae9cb280859151cc0504c))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.3.0...v0.3.1)

## [0.3.0] - 2026-11-15

### Features

- Updated global queue ([025c83e](https://github.com/hoknie/ai-pipeline/commit/025c83e09da88410f30ab322f590223afbfeec36))
- Added runtime pools, updated stats ([3e8204f](https://github.com/hoknie/ai-pipeline/commit/3e8204fc321eb3a0d3a9301cd901f1d90262d810))
- Added relations for tasks in web ui ([61e7c06](https://github.com/hoknie/ai-pipeline/commit/61e7c06072db89f8103eada76a353a5be529ebf9))
- Added relations for tasks ([fbd9e29](https://github.com/hoknie/ai-pipeline/commit/fbd9e2962acbb5a353db26a19a8d0552efc71b16))
- Updated global queue view ([1e9e578](https://github.com/hoknie/ai-pipeline/commit/1e9e5781ecc098e90678a4e1f980dc253a29ae9c))
- Updated form for cross task ([0d739aa](https://github.com/hoknie/ai-pipeline/commit/0d739aac4ffbab9df7a242a43797d98fd86d02bc))
- Removed tokens cost ([6243ec3](https://github.com/hoknie/ai-pipeline/commit/6243ec3d04797853e53f3311ccbe48ebf16cd691))
- Added names to stats ([23eb003](https://github.com/hoknie/ai-pipeline/commit/23eb0032d27b5e89a7d452114616d6106e46572e))
- Added global queue and cross project tasks ([21db479](https://github.com/hoknie/ai-pipeline/commit/21db479c06f29fa0f3f691b3e08b9cc94fb11eed))
- Added runtime configuration ([998a851](https://github.com/hoknie/ai-pipeline/commit/998a851f4cc7c84089683d32362d7a4e51910171))
- Added attaches to task ([e02cc2c](https://github.com/hoknie/ai-pipeline/commit/e02cc2c98de38f63d26cb1fb7eaa14fdf9404517))
- Added full size new task page ([9247cbf](https://github.com/hoknie/ai-pipeline/commit/9247cbf3ad3cd87660ee5c270d8fd8e559f3b05f))
- Added segmentation by models to stats ([a216d26](https://github.com/hoknie/ai-pipeline/commit/a216d26562fe1a1a1b7c4bd0b6c592e583d4287c))
- Added script highlight ([8a0e5f0](https://github.com/hoknie/ai-pipeline/commit/8a0e5f002186d028cfb1b01c0a3047bc6171b51d))
- Added pipeline variant ([e6f5039](https://github.com/hoknie/ai-pipeline/commit/e6f50399b34a81943c95604268b12a40fe7d6aa5))

### Fixes

- Updated variant on task change ([e1966f4](https://github.com/hoknie/ai-pipeline/commit/e1966f4e7a9735e95d9ca2534b44a89cb7507363))

### Other

- **build:** Bump version ([c10f879](https://github.com/hoknie/ai-pipeline/commit/c10f8790ec658cb962a35629281881ceddb3b31c))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.2.1...v0.3.0)

## [0.2.1] - 2026-11-13

### Features

- Added queue filters for runs ([ee9ef76](https://github.com/hoknie/ai-pipeline/commit/ee9ef76dbd82578b29db516fcbe57bd0b167067d))
- Added mcp servers for agents (isolated env) ([740d6da](https://github.com/hoknie/ai-pipeline/commit/740d6da32a6e698d9791c28f694ae779b7a9dffc))
- Removed unnecessary buttons in runs ([f8cb498](https://github.com/hoknie/ai-pipeline/commit/f8cb498ae2a8aecabae4c5fd76c0078990087062))
- Added cancel auto delivery on run ([9b57d86](https://github.com/hoknie/ai-pipeline/commit/9b57d86a1bc4a53efc450633a854dce1288dad56))

### Fixes

- Added deny for observer repair failed runs ([939c47a](https://github.com/hoknie/ai-pipeline/commit/939c47adc79d24d4700ce469311481b1c14fb41b))
- Removed bug with sticky block in stats ([63906d1](https://github.com/hoknie/ai-pipeline/commit/63906d1c32c36b796802cc6bbecee79e7049e861))

### Build and CI

- Bump version ([6239ef0](https://github.com/hoknie/ai-pipeline/commit/6239ef0fe84c792caf972f6dff5529e0668773a6))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.2.0...v0.2.1)

## [0.2.0] - 2026-11-12

### Features

- Updated tests ([4fbf566](https://github.com/hoknie/ai-pipeline/commit/4fbf5662ccd62f3d7b2bfa2612bda822a311a538))
- Updated follow button ([d0322a0](https://github.com/hoknie/ai-pipeline/commit/d0322a0479710c89da13dd46a56fe565d1ae2ed5))
- Labeled slugs ([fe2aa34](https://github.com/hoknie/ai-pipeline/commit/fe2aa34d7d88fd69f279cda256b912f5615664bd))
- Added follow button ([3dedd83](https://github.com/hoknie/ai-pipeline/commit/3dedd8393af0a839460234abe5c5937a580054ca))
- Updated query for runs load ([30276d4](https://github.com/hoknie/ai-pipeline/commit/30276d47c8c32026a90ba5af98207e11d348d25b))
- Added spec name everywhere ([1c1ac54](https://github.com/hoknie/ai-pipeline/commit/1c1ac5402285b9a6a876018d97dbf6e625d34bb8))
- Added mcp run show tool ([605e485](https://github.com/hoknie/ai-pipeline/commit/605e485ae62c6e4431d257a08fd55e31c3a26217))
- Added enable flag for runtimes ([9413d24](https://github.com/hoknie/ai-pipeline/commit/9413d2456acccde57b5cf06b3ce16647f6da08b0))
- Added model list load in select ([f8714b3](https://github.com/hoknie/ai-pipeline/commit/f8714b343a26334b6a8216388f38fb3ceaad4469))
- Added stage status and deny edit system stage from project ([6e4a88d](https://github.com/hoknie/ai-pipeline/commit/6e4a88d6c45e13ed7e2f157db815dd0fca1d3f33))
- Added stats dashboard (alpha) ([4fda952](https://github.com/hoknie/ai-pipeline/commit/4fda95285c7252f1f8a3e099987370bed3bb9b13))
- Added stage on run uncompleted status ([9a47683](https://github.com/hoknie/ai-pipeline/commit/9a476834cbfa57ad90392f910f4f874d9c77b869))
- Removed prj delete button ([f394ff4](https://github.com/hoknie/ai-pipeline/commit/f394ff44428c03e5ddb7e61be39d47a409811e6c))
- Init stats ([b8e56da](https://github.com/hoknie/ai-pipeline/commit/b8e56daae54e63c2b85acf1b3e7da6c7945267f5))
- Moved topology to pipeline ([36b97e8](https://github.com/hoknie/ai-pipeline/commit/36b97e82699e2fda9467003c30b376652feab234))
- Updated header menu ([cf96b60](https://github.com/hoknie/ai-pipeline/commit/cf96b60fc39f7422e3bf7507287fee44e3a05bb6))
- Updated actions view ([a806212](https://github.com/hoknie/ai-pipeline/commit/a806212dd76355d1ab710b25865f7c9ae201bbab))
- Updated pipeline scheme ([c88141b](https://github.com/hoknie/ai-pipeline/commit/c88141b4c7512c0e21bcb12693b8962d74953e90))
- Added network settings and cmd multi support ([dd85b49](https://github.com/hoknie/ai-pipeline/commit/dd85b497eca94f4bc3e66ffd852d9efc3aaf7b3c))
- Updated filters ([2287670](https://github.com/hoknie/ai-pipeline/commit/2287670699340048457519fb17b3b08f24553a90))
- Disallow human auto answers for direct mode ([c634eeb](https://github.com/hoknie/ai-pipeline/commit/c634eebaf09f74fe677660bc163ab5fd7fe195f0))

### Fixes

- Updated status display in queue ([bad65a4](https://github.com/hoknie/ai-pipeline/commit/bad65a4cf7c1dc534cbe978eeb0e2bc1afe8a492))
- Removed space between headers in background procs ([8ea8ca4](https://github.com/hoknie/ai-pipeline/commit/8ea8ca4bd96fe41bcdb7904c6ab3e0337dc4b563))
- Updated stats link ([e94c197](https://github.com/hoknie/ai-pipeline/commit/e94c1973fa866f9daacfdaa52731a6bab3c83279))
- Updated chain select in observer ([7744e54](https://github.com/hoknie/ai-pipeline/commit/7744e549deca55956a76e4f8c95ccda767e64a88))

### Other

- Updated changelog and release arch name ([0597f38](https://github.com/hoknie/ai-pipeline/commit/0597f3876f9bea72d0d0671dcf03822c2e1efc11))

[Full diff](https://github.com/hoknie/ai-pipeline/compare/v0.1.0...v0.2.0)

## [0.1.0] - 2026-11-10

### Features

- History updated ([ad2cccc](https://github.com/hoknie/ai-pipeline/commit/ad2cccca91ca1f8abbf849c06cafe7cf73d85470))
- Added observer history ([f9c43d4](https://github.com/hoknie/ai-pipeline/commit/f9c43d4067cfad7c0fb27ada7c551c0dcb638590))
- Added project controls ([7a1708a](https://github.com/hoknie/ai-pipeline/commit/7a1708ac2efe562cbd7c51092059a53189da940f))
- Updated tokens calc ([7ee4166](https://github.com/hoknie/ai-pipeline/commit/7ee4166cff1f77890182bd11c29f8dd35602de41))
- Added runtime chains ([f2d66a2](https://github.com/hoknie/ai-pipeline/commit/f2d66a28ffa949e0918af73552653fd60e93bc6b))
- Added agy runtime ([010b908](https://github.com/hoknie/ai-pipeline/commit/010b90884ba699166ada965a99747b20585e5a35))
- Updated tests ([b38123e](https://github.com/hoknie/ai-pipeline/commit/b38123e4c28dd9dc82dc3c5c38eaa58d7705d54b))
- Small refactoring (pt 5) ([78cfe52](https://github.com/hoknie/ai-pipeline/commit/78cfe5255f78b4ec16447135376d3b14d6bfd55b))
- Small refactoring (pt 4) ([87dedd1](https://github.com/hoknie/ai-pipeline/commit/87dedd157b7bc6fd57c61ae5ff7aa346b140dbf5))
- Small refactoring (pt 3) ([8e70411](https://github.com/hoknie/ai-pipeline/commit/8e7041155b3c8e1aa72ce2b54c28eba25cbe69ad))
- Small refactoring (pt 2) ([7e343a6](https://github.com/hoknie/ai-pipeline/commit/7e343a6206d73e625f652127c8da439930839588))
- Small refactoring ([ecb7587](https://github.com/hoknie/ai-pipeline/commit/ecb7587c0c2599051cec8c7a430a4c67410c7efa))
- Updated pipeline and notifications ([8473d51](https://github.com/hoknie/ai-pipeline/commit/8473d51226b1f7b14a6466d21da1ac23d752b2f4))
- Added observer, actions in pipe, ([60af33c](https://github.com/hoknie/ai-pipeline/commit/60af33c5a1b08fce5bdf9d45d4e0f1803fbf1831))
- Updated pipeline import, added tags for pipelines, updated ui for tasks and queue ([e70234f](https://github.com/hoknie/ai-pipeline/commit/e70234f5e9df334ae846ea78d65700170db6cb0b))
- Updated run filters ([687b88f](https://github.com/hoknie/ai-pipeline/commit/687b88fb38a4d3b70b7ee4b538ecd33e25dc9dd7))
- Added mcp to specialist ([c8f4980](https://github.com/hoknie/ai-pipeline/commit/c8f498003b2cd08397ec24db610931c2e98c252f))
- Added stop demon only, changed max executor logic, updated tags, added artifacts and other ([7a17050](https://github.com/hoknie/ai-pipeline/commit/7a1705066f55cfdf4b6050a2ccb8c744c269b064))
- Updated delivery mark ([d8a8c13](https://github.com/hoknie/ai-pipeline/commit/d8a8c136b884e3a6beff9d34c2f2f15c3c11aa34))
- Show time for msg in journal ([17f1aeb](https://github.com/hoknie/ai-pipeline/commit/17f1aebad5769244d29b051f1fbf5de30397a4cc))
- Updated background procs ([3a2f1c4](https://github.com/hoknie/ai-pipeline/commit/3a2f1c47b151f0a191fbf9502e5425f8d2e72060))
- Added diff show and spec data ([06b3567](https://github.com/hoknie/ai-pipeline/commit/06b3567eab11d0de91d0644cb04435ba5289f8e0))
- Updated tests for ci ([cbd3fc5](https://github.com/hoknie/ai-pipeline/commit/cbd3fc5a1bb93b1eac9a690bad8f743a9da43c78))
- Updated test and cli ([c4f3cbb](https://github.com/hoknie/ai-pipeline/commit/c4f3cbb4e7920b0841e3bb8750003ff643ae865b))
- Updated test ([707b35b](https://github.com/hoknie/ai-pipeline/commit/707b35bb3c02c995dfc4be7280897593ce907680))
- Added attempts for questions ([532d599](https://github.com/hoknie/ai-pipeline/commit/532d599b6cf5ebac5c7504b597c304d8fce72ec8))
- Added parent link for tasks ([b7354e1](https://github.com/hoknie/ai-pipeline/commit/b7354e19b6dd67b39e41ee934f8e5f0154215a51))
- Updated cancel task ([ab1ce21](https://github.com/hoknie/ai-pipeline/commit/ab1ce21dc2efea45ac1cb3226ac9bf4230187181))
- Updated auto-answer and freeze ([6eebcc1](https://github.com/hoknie/ai-pipeline/commit/6eebcc1f650513e8498645caeba03bf1152b988e))
- Added auto-answer ([7822ad8](https://github.com/hoknie/ai-pipeline/commit/7822ad85efcb3b62b38ecfb56aafb08a4198f7a8))
- Added freeze mode ([83bde98](https://github.com/hoknie/ai-pipeline/commit/83bde98ff33c60b2ba5dbc6d1bf628d029df2c88))
- Updated task list ([d9912b1](https://github.com/hoknie/ai-pipeline/commit/d9912b18bb82820c249b0de84162e4c5aa5049e6))
- Added pause and updated settings page ([72255bd](https://github.com/hoknie/ai-pipeline/commit/72255bd347ff2ef942c8bccb9e7ed813cec7937f))
- Speed up tests (#1) ([e4198bd](https://github.com/hoknie/ai-pipeline/commit/e4198bd7b41c1d6406007bc91a196d7a46e2ac4a))
- Updated ui ([5845fbc](https://github.com/hoknie/ai-pipeline/commit/5845fbc50cdef84b966f0e9b8e645a66d7d2ce5c))
- Updated settings page, added proc list to footer ([f8dfc5e](https://github.com/hoknie/ai-pipeline/commit/f8dfc5eb878377b3afa0cab76ff1fad6fb37f579))
- Added retry button for task with fresh state ([81b49c6](https://github.com/hoknie/ai-pipeline/commit/81b49c6ccb0bfd5a3963e5ba2b26c6390c2e018c))
- Added support for cancel broken task ([8ae615c](https://github.com/hoknie/ai-pipeline/commit/8ae615cb1b33068b5470cddc2b0a037333421282))
- Redesigned steps skip ([3f17b06](https://github.com/hoknie/ai-pipeline/commit/3f17b063b0b0e436c91c4ef3c572ae7b339fb3e7))
- Updated task open by id ([1a172fc](https://github.com/hoknie/ai-pipeline/commit/1a172fcbc459325df7c6bdbc67a7ac12564b9f1a))
- Added task num, settings page ([5d1f27b](https://github.com/hoknie/ai-pipeline/commit/5d1f27b48955f359029ed6f9045a89ced846ee14))
- Updated footer ([fba4b83](https://github.com/hoknie/ai-pipeline/commit/fba4b835b639768983c7e207afcf8a9757fce366))
- Updated task create ([bd24c9f](https://github.com/hoknie/ai-pipeline/commit/bd24c9f880ffebd84d06d9443763c300ce829e8d))
- Added runtime settings ([cdf79c8](https://github.com/hoknie/ai-pipeline/commit/cdf79c8f7da6d853952d10e619aede72f857627d))
- Task removed from run list if task was requeue ([c708146](https://github.com/hoknie/ai-pipeline/commit/c708146e38037273111a768c2e2a57286bfcbf98))
- Speed up tests ([aaea514](https://github.com/hoknie/ai-pipeline/commit/aaea514ba1e2af205f84588d27ecc49ca1052cba))
- Removed from run list queue texts ([2eab195](https://github.com/hoknie/ai-pipeline/commit/2eab195bba121dadee04af3349d0cc816d6230ee))
- Added skip stage btn ([072ac92](https://github.com/hoknie/ai-pipeline/commit/072ac92b5c684c9f73c510bef206ad98ddf510ac))
- Added usage info and wait status for stage ([351dba8](https://github.com/hoknie/ai-pipeline/commit/351dba831e3c566b345fa042d4f47f7d3e18086a))
- Queue task can skip now, ui improved ([77fb95b](https://github.com/hoknie/ai-pipeline/commit/77fb95b6606946b7b723baedcc73e0e07ecf0332))
- Updated queue settings ([bccef87](https://github.com/hoknie/ai-pipeline/commit/bccef87a915a363add255e5b58b7be0225c31d04))
- Added system stages ([7bc320e](https://github.com/hoknie/ai-pipeline/commit/7bc320ee50aef5747a0b7a164f34d1ea96351273))
- Updated queue related task name ([6a4d68e](https://github.com/hoknie/ai-pipeline/commit/6a4d68ea01ba1bba770224886a58cbc8741601d2))
- Updated ui for task type ([083de3b](https://github.com/hoknie/ai-pipeline/commit/083de3bb3a39b57920ace4935624d16123e89a98))
- Updated run log for progress msg ([4aafbc7](https://github.com/hoknie/ai-pipeline/commit/4aafbc784bff8fe3a011a17d7352aa305c548bc4))
- Move settings queue to left side and added autopilot and skip stages ([e9b7b55](https://github.com/hoknie/ai-pipeline/commit/e9b7b5584e6df9e2a27ac387275c7af60f1695c9))
- Ui updated ([d6e3449](https://github.com/hoknie/ai-pipeline/commit/d6e344947f576742ac12f2f0e7b3733259c81740))
- Added queue relations ([0c260d6](https://github.com/hoknie/ai-pipeline/commit/0c260d6e791cb687a29711b4e6aeb3008c524e6e))
- Added task progress by step ([c18cf6d](https://github.com/hoknie/ai-pipeline/commit/c18cf6da708af1614cae073231f02788dcadbe55))
- Updated queue ([cd1b8b4](https://github.com/hoknie/ai-pipeline/commit/cd1b8b4d74284b851e1ec33e91ada29b4379a9ef))
- Added install and tags ([7b11362](https://github.com/hoknie/ai-pipeline/commit/7b11362bd37ae559bac8ca63c4a1aa10ed6b3eca))

### Fixes

- Updated release wf ([72f2471](https://github.com/hoknie/ai-pipeline/commit/72f24719ae947c56092cc6845ee72734b421bfb8))
- Updated release script ([97336ce](https://github.com/hoknie/ai-pipeline/commit/97336ceb6bb48e737affd35f97702f2458323190))
- Updated skip step in ui ([6fe81e8](https://github.com/hoknie/ai-pipeline/commit/6fe81e8dde0063ce5f36d4a7d90c0875aa0d958e))
- Updated test ([a674dca](https://github.com/hoknie/ai-pipeline/commit/a674dca3d6f05d33f4757835923a5c93aaefee4d))
- Cost now shop up too ([8b8b8bb](https://github.com/hoknie/ai-pipeline/commit/8b8b8bb7e9d46c7a0263c4a261bf7332f0e0e9f3))
- Updated cancel on limit and added ability to return in queue ([7cadb62](https://github.com/hoknie/ai-pipeline/commit/7cadb62f7e7ed3d3bc7282a7666a467a698af648))
- Updated long resovle from endless checks ([eb589d6](https://github.com/hoknie/ai-pipeline/commit/eb589d6920bc6896afcf629ac82573eb8bb68c3c))

### Other

- **ci:** Added gh workflow and changelog ([99c573b](https://github.com/hoknie/ai-pipeline/commit/99c573b86154b805f4b7e660ec78971d8298c697))
- **docs:** Renew docs ([4c1888c](https://github.com/hoknie/ai-pipeline/commit/4c1888cced0fa5d06bd251e63ddfdce378f6105d))
- Init ([116ba4f](https://github.com/hoknie/ai-pipeline/commit/116ba4f2ee74ac388fd8bbd47c8f5fa4c26bc246))
