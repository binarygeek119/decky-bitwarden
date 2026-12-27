# Decky Bitwarden

A Bitwarden/Vaultwarden plugin for Steam Deck via Decky Loader.

## Features

- 🔐 Login with your Bitwarden or Vaultwarden credentials
- 🔍 Search your vault items
- 👁️ View usernames and passwords
- 📋 Copy credentials to clipboard
- ⭐ Favorites support
- 🔄 Auto-updater from GitHub releases
- ⚙️ Configurable server URL for self-hosted instances

## Installation

### From Plugin Store (Recommended)
Search for "Decky Bitwarden" in the Decky Loader plugin store.

### Manual Installation
1. Download the latest `decky-bitwarden-v*.zip` from [Releases](https://github.com/binarygeek119/deck-bitwarden/releases)
2. Extract to `~/homebrew/plugins/`
3. Restart Decky Loader or reboot your Steam Deck

## Usage

1. Open the Decky menu in Gaming Mode
2. Navigate to the Decky Bitwarden plugin
3. Enter your server URL (default: `https://vault.bitwarden.com`)
4. Enter your Bitwarden email and master password
5. Click **Login**
6. Search your vault and copy credentials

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

## Configuration

The plugin stores your credentials in `~/.config/decky-bitwarden/settings.json`. This includes:
- Server URL (for Vaultwarden or custom Bitwarden instances)
- Email
- Master password hash
- Device identifier

## Security Notes

- Your master password is hashed using PBKDF2-SHA256 before storage
- All vault decryption happens on-device (no data is sent to third-party servers)
- The plugin uses Bitwarden's official PBKDF2-SHA256 + AES-256-CBC encryption scheme
- Only supports PBKDF2 KDF (Argon2 is not yet supported)
- Settings are stored in `~/.config/decky-bitwarden/` (XDG-compliant location)

## License

GPL-3.0-or-later

## Credits

Built with the [Decky Plugin Template](https://github.com/SteamDeckHomebrew/decky-plugin-template)
