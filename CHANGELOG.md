# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.24] - 2026-12-27

### Changed
- Version bump for release packaging.

## [0.5.23] - 2026-12-27

### Fixed
- **Clipboard copy (plain text)** - Copy now uses a backend system-clipboard path (`wl-copy`/`xclip`/`xsel`) first, so Steam Deck Game Mode receives plain text instead of a `data:text/plain,...` clipboard value; browser fallbacks remain.

## [0.5.22] - 2026-12-27

### Fixed
- **Clipboard copy on Steam Deck** - Username/password/URI copy now uses a CEF-safe fallback (`textarea` + `execCommand`) before `navigator.clipboard`, fixing cases where copy failed or produced the wrong clipboard contents in Game Mode.

## [0.5.21] - 2026-12-27

### Changed
- Hide manual fingerprint button on the lock screen (auto-start fingerprint unlock handles it).

## [0.5.20] - 2026-12-27

### Changed
- Confirm before disabling fingerprint unlock.

## [0.5.19] - 2026-12-27

### Changed
- Confirm before clearing PIN.

## [0.5.18] - 2026-12-27

### Changed
- Removed "Test Update Flow" button from Updates panel.

## [0.5.17] - 2026-12-27

### Changed
- When fingerprint unlock is enabled, the plugin auto-starts fingerprint verification when the vault is locked (manual button remains as retry).

## [0.5.16] - 2026-12-27

### Changed
- Folder selector now uses left/right arrows to move between folders.
- Moved Security and Session sections above Vault in the plugin UI.

## [0.5.15] - 2026-12-27

### Added
- **Vault PIN lock** - Set/change/clear a PIN (4-10 digits) in the Security panel. When a PIN is set, the vault locks on open and requires PIN entry (controller-friendly keypad).
- **Fingerprint unlock (best-effort)** - Optional fingerprint unlock toggle (requires PIN). Uses `fprintd-verify` when available; shows clear errors when unavailable/not enrolled.
- **Author shown on plugin page** - "Decky Bitwarden by binarygeek119".

## [0.5.14] - 2026-12-27

### Fixed
- **Per-item cipher key decryption** - Decrypt each cipher's own `key` (when present) and use it to decrypt that item's name/username/password/URIs, fixing "[decryption error]" on entries that use per-item keys.

## [0.5.13] - 2026-12-27

### Added
- **Folder support** - Vault now loads Bitwarden folders (decrypted names), shows a folder filter (`All folders` / `No folder` / specific folder), and filters entries by selected folder. Folder info is included in the offline cache.

## [0.5.12] - 2026-12-27

### Fixed
- **Search filtering race condition** - Ignore stale vault search responses so typing (e.g. "hulu") shows results for the latest query; normalize search term to string.

## [0.5.11] - 2026-12-27

### Added
- **Offline vault cache** - After a successful sync, decrypted login items are saved encrypted (device key, 0600) to `~/.config/decky-bitwarden/vault_cache.json`. When the server is unreachable or login fails, the plugin serves the cached vault and marks it as offline.

## [0.5.10] - 2026-12-27

### Fixed
- **Vault entries showing raw encrypted strings** - Fixed cipher-string parsing for Bitwarden type 2 format (`2.iv|ct|mac`, 3 parts) which was incorrectly rejected by a 4-part check; added type 0 support and safer padding/format handling.
- **Profile symmetric key support** - When sync includes `profile.key`, decrypt it with the stretched master key and use the resulting enc/mac keys for vault item decryption (modern Bitwarden/Vaultwarden account-key model).

## [0.5.9] - 2026-12-27

### Fixed
- **Frontend/backend callable name mismatch** - Added camelCase backend aliases (`getConfig`, `isLoggedIn`, `getVault`, `syncVault`, `getVersion`, `checkForUpdate`, `performUpdate`, `testUpdateFlow`) so Decky loader resolves the methods the frontend calls. This fixes "Failed to load config: Python Exception" and restores config load, session restore/auto-login, vault sync, and update checks.
- Made `get_config`/`is_logged_in` defensive so they return safe errors instead of crashing the loader call.

## [0.5.8] - 2026-12-27

### Fixed
- **Auto-login on plugin reopen** - When saved credentials exist, the login screen now auto-attempts login on open (and the button shows "Login (use saved password)"). Backend decryption/migration of saved master password is more resilient and logs failures instead of silently returning empty.
- **Empty vault / missing login entries** - Added fallback to `/api/ciphers` (with pagination) when `/api/sync` returns no ciphers, accept `type` as int or string, treat empty-string `deletedDate` as not deleted, and add diagnostic logging (response keys, cipher counts by type, returned login items, decryption failures).

## [0.5.7] - 2026-12-27

### Fixed
- (internal/unreleased build rolled into 0.5.8)

## [0.5.6] - 2026-12-27

### Fixed
- **More reliable session restore/auto-login on plugin reopen** - On every open the UI now calls `isLoggedIn` (which auto-logs in from `settings.json`), and if that fails or isn't available on an older backend, falls back to `getVault("")` which also auto-authenticates from saved settings. Shows "Restoring session / auto-logging in…" until confirmed, so the login screen never flashes.
- Added backend logging for automatic login attempts from `getVault`.

## [0.5.5] - 2026-12-27

### Security
- **No plaintext master password in `settings.json`** - Added `password_hash` (PBKDF2-HMAC-SHA256 verifier) and `master_password_enc` (AES-256-GCM encrypted password, key stored in `~/.config/decky-bitwarden/.key` with 0600 permissions). `settings.json` is also written with 0600 permissions.
- Existing plaintext `master_password` in `settings.json` is automatically migrated to the hashed/encrypted format on first use.
- `getConfig` no longer sends the decrypted password to the frontend (returns `has_password` only); the login screen shows a hint that the saved password is encrypted.
- A one-way hash alone cannot be used to derive Bitwarden's master key, so the encrypted copy is kept for auto-login / vault unlock; the `password_hash` provides a verifier without exposing the password.

## [0.5.4] - 2026-12-27

### Fixed
- **Hardened session persistence across plugin page closes** - The UI now remembers the logged-in flag in `sessionStorage` (cleared only on explicit Logout), so reopening the plugin page shows the vault immediately without waiting for/requiring a re-login. The backend still verifies/restores its session from `settings.json` in the background (and `getVault` auto-logs in if the backend token was lost).
- Added `is_logged_in` log lines to make session diagnostics clearer.

## [0.5.3] - 2026-12-27

### Added
- **Auto-login from `settings.json` on plugin reopen** - When the backend has no active session (e.g. after a Decky restart), opening the plugin now automatically authenticates using the saved server URL, email, and master password before showing the vault. Only an explicit "Logout" keeps you on the login screen.
- If auto-login fails (e.g. wrong password or server offline), the login screen opens with saved fields pre-filled and the error reason shown.

## [0.5.2] - 2026-12-27

### Added / Fixed
- **Session persists when closing and reopening the plugin page** - Added backend `isLoggedIn` / `logout` callables. On mount the UI now asks the backend for the active session state instead of always resetting to the login screen. The vault stays available until you explicitly click "Logout" or Decky Loader restarts.
- "Logout" now actually clears the backend token/keys (previously it only hid the vault in the UI).

## [0.5.1] - 2026-12-27

### Fixed
- **Corrupted saved server URL (`https://https:/...`)** - `configure`, `get_config`, and `_server_url` now normalize duplicated/malformed schemes (e.g. `https:/host`, `https://https://host`, missing scheme, trailing slashes) instead of trying to resolve a host literally named `https`. This fixes `ClientConnectorDNSError: Cannot connect to host https:443` on pre-login.

## [0.5.0] - 2026-12-27

### Fixed
- **"vunknown" version display** - Added `getVersion` backend method; the Updates panel now shows the actual installed version even if an update check fails.
- **Update check diagnostics** - Errors now include the exception type/message and GitHub API response body, and the API request sends explicit `Accept` / `User-Agent` headers.

## [0.4.9] - 2026-12-27

### Fixed
- **Pre-login connection errors** - Normalize the configured server URL (strip trailing slashes, add `https://` if missing), try both `/identity/accounts/prelogin` and `/api/accounts/prelogin`, and return the exact attempted URL + error class in the UI toast.
- **SSL fallback robustness** - Detect certificate verification failures from both `aiohttp.ClientSSLError` and wrapped SSL error messages, then retry with verification disabled (verified locally against a self-signed HTTPS server using bundled aiohttp 3.14.5).
- Respect `HTTP(S)_PROXY`/`NO_PROXY` environment variables via `ClientSession(trust_env=True)`.
- OAuth login errors now include the server's response body for easier diagnosis.

## [0.4.8] - 2026-12-27

### Fixed
- **Login failed (404)** - Corrected the Bitwarden OAuth token endpoint from `/identity/connect/oauth/token` to `/identity/connect/token` (verified against Bitwarden's OpenID configuration).
- **SSL fallback hardening** - HTTPS requests now verify certificates by default and only fall back to unverified mode if a certificate error occurs (fixes SteamOS CA issues without disabling verification unconditionally).

## [0.4.7] - 2026-12-27

### Fixed
- **SSL Certificate Verification Error** - Fixed "cannot reach domain" error when checking for updates on SteamOS. Added permissive SSL context to handle outdated CA certificates on SteamOS.

## [0.4.5] - 2026-12-27

### Fixed
- **Auto-reload saved config on login screen** - When opening the plugin without being logged in, saved credentials (server URL, email, password) now automatically load into the form fields
- Added config loading state to prevent login button from being clicked before config is loaded
- Backend `get_config` now returns the saved password so it can be pre-filled in the login form

## [0.4.4] - 2026-12-27

### Fixed
- **Critical installation fix** - Restructured zip file to include root directory `decky-bitwarden/` as required by Decky Loader
- Plugin now installs correctly on Steam Deck
- All previous fixes included (asyncio import, password censoring, settings persistence)

## [0.4.3] - 2026-12-27

### Fixed
- Added missing `asyncio` import that was preventing plugin from loading

## [0.4.2] - 2026-12-27

### Security
- Master password is now censored in all log output (shows as `pass****word`)

## [0.4.1] - 2026-12-27

### Changed
- Settings are now saved before attempting login to prevent data loss

## [0.4.0] - 2026-12-27

### Changed
- Moved UpdaterPanel to always show on main screen (before login)
- Users can now check for updates before logging into Bitwarden
- Update button now visible on the login screen

## [0.3.0] - 2026-12-27

### Added
- **Test Update Flow button** to validate the self-updater without installing
- Backend `test_update_flow()` method that checks for updates and validates download URL
- Real-time feedback showing which step of the update process is being tested
- Detailed error messages with step information for debugging

### Changed
- Enhanced test button from UI simulation to actual backend testing
- Improved error handling in update flow tests

## [0.2.0] - 2026-12-27

### Added
- **Sync Vault button** in VaultPanel to manually refresh vault data from server
- Backend `sync_vault()` method for explicit vault synchronization
- Toast notifications for sync progress and completion
- Item count displayed in sync completion toast

### Changed
- Improved error handling for sync operations
- Better loading states during vault operations

## [0.1.0] - 2026-12-27

### Added
- Initial release
- Login to Bitwarden or Vaultwarden servers
- Search vault items by name, username, or URL
- View login credentials (username, password, URIs)
- Copy credentials to clipboard
- Favorites support with star indicators
- Auto-updater from GitHub releases
- Configurable server URL for self-hosted instances
- PBKDF2-SHA256 + AES-256-CBC encryption (Bitwarden standard)
- GitHub Actions CI/CD for automated builds
- Manual installation instructions
- GPL-3.0-or-later license
