# Decky Bitwarden

A Bitwarden/Vaultwarden plugin for Steam Deck via Decky Loader.

**Repository:** https://github.com/binarygeek119/decky-bitwarden

## Features

- 🔐 Log in with your Bitwarden or Vaultwarden account
- 🔓 Auto-login / session restore using saved credentials
- 🔍 Search vault items and filter by folder
- 👁️ View usernames and passwords
- 📋 Copy credentials to clipboard
- 📦 Offline encrypted vault cache (read-only fallback when the server is unreachable)
- 🔢 Optional PIN lock (4-10 digits) for quick vault unlock
- 🖐️ Optional fingerprint unlock (best-effort, via `fprintd-verify`; requires PIN)
- 🔄 In-plugin update checks and one-click updates from GitHub releases
- 🚪 Explicit logout to clear the active session
- ⚙️ Configurable server URL for self-hosted Vaultwarden/Bitwarden instances

## Installation

### From Plugin Store (Recommended)
Search for "Decky Bitwarden" in the Decky Loader plugin store.

### Manual Installation
1. Download the latest `decky-bitwarden-<version>.zip` from [Releases](https://github.com/binarygeek119/decky-bitwarden/releases)
2. Extract it to `~/homebrew/plugins/`
3. Restart Decky Loader or reboot your Steam Deck

## Usage

1. Open the Decky menu in Gaming Mode.
2. Open **Decky Bitwarden**.
3. Enter your server URL (default: `https://vault.bitwarden.com`), email, and master password.
4. Click **Login**. Saved credentials can be used for auto-login on reopen.
5. Search your vault, filter by folder, and copy usernames/passwords as needed.
6. (Optional) In **Security**, set a PIN and enable fingerprint unlock if your device supports `fprintd`.
7. Use **Logout** when you want to clear the active backend session.

## Development

### Prerequisites
- Node.js 20+
- pnpm 9+
- Python 3.11+

### Build
```bash
pnpm install
pnpm build
```

### Local Testing
After building, copy the plugin to `~/homebrew/plugins/decky-bitwarden/` on your Steam Deck:
```bash
# From the project root
rsync -av --exclude=node_modules . deck@steamdeck.local:~/homebrew/plugins/decky-bitwarden/
```

Then restart Decky Loader on the Deck.

## Configuration & Data

The plugin stores its data in `~/.config/decky-bitwarden/` (XDG-style location):

- `settings.json` - server URL, email, password verifier/hash, encrypted master password, PIN hash, and security settings
- `.key` - device-local key used to encrypt sensitive local data (created with `0600` permissions)
- `vault_cache.json` - encrypted offline vault cache (when available)

## Security Notes

- The master password is **not stored in plaintext**. The plugin stores a PBKDF2-HMAC-SHA256 verifier and an AES-256-GCM encrypted copy for local unlock/auto-login.
- The encryption key for locally stored secrets is device-local (`~/.config/decky-bitwarden/.key`, `0600` permissions).
- Settings and cached vault data are written with restrictive permissions (`0600`).
- Vault decryption happens on-device; credentials are not sent to third-party servers by this plugin.
- The plugin uses Bitwarden's PBKDF2-SHA256 + AES-256-CBC/AES-256-GCM encryption scheme (as used by supported vault items).
- Only PBKDF2 KDF is supported (Argon2 is not yet supported).
- Fingerprint unlock is best-effort and depends on `fprintd-verify` availability/enrollment on the device.

## License

GPL-3.0-or-later

## Credits

Built with the [Decky Plugin Template](https://github.com/SteamDeckHomebrew/decky-plugin-template).
