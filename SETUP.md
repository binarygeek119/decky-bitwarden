# Quick Setup Guide

## For Users

### Option 1: Manual Install (Current)
1. Build the plugin locally:
   ```bash
   pnpm install
   pnpm build
   ```

2. Copy to your Steam Deck:
   ```bash
   # Replace 'deck' with your Steam Deck's username if different
   rsync -av --exclude=node_modules --exclude=.git . deck@steamdeck.local:~/homebrew/plugins/decky-bitwarden/
   ```

3. SSH into your Steam Deck and restart Decky:
   ```bash
   ssh deck@steamdeck.local
   sudo systemctl restart plugin_loader
   ```

4. Open Decky menu in Gaming Mode and configure your credentials

### Option 2: GitHub Release (Once Published)
1. Go to [Releases](https://github.com/binarygeek119/deck-bitwarden/releases)
2. Download the latest `decky-bitwarden-v*.zip`
3. Extract to `~/homebrew/plugins/`
4. Restart Decky Loader

## For Developers

### Initial Setup
```bash
# Clone the repo
git clone https://github.com/binarygeek119/deck-bitwarden.git
cd deck-bitwarden

# Install dependencies
pnpm install

# Build frontend
pnpm build

# Install Python dependencies locally (optional, for testing)
pip install -r requirements.txt
```

### Development Workflow
```bash
# Watch mode (auto-rebuild on changes)
pnpm watch

# In another terminal, sync to Steam Deck
while true; do
  rsync -av --exclude=node_modules --exclude=.git . deck@steamdeck.local:~/homebrew/plugins/decky-bitwarden/
  sleep 5
done
```

### Creating a Release
```bash
# Update version in package.json
npm version patch  # or minor/major

# Push tag
git push && git push --tags

# GitHub Actions will automatically:
# 1. Build the plugin
# 2. Create a release
# 3. Attach the zip file
```

## Testing the Self-Updater

1. Make a change to the code
2. Bump the version in `package.json`
3. Create and push a tag: `git tag v0.2.0 && git push --tags`
4. Wait for GitHub Actions to build and publish
5. On your Steam Deck, open the plugin and click "Check for Updates"
6. Click "Install Update"
7. Restart Decky Loader when prompted

## Troubleshooting

### Plugin doesn't appear in Decky
- Check that files are in `~/homebrew/plugins/decky-bitwarden/`
- Restart Decky: `sudo systemctl restart plugin_loader`
- Check logs: `journalctl -u plugin_loader -f`

### Login fails
- Verify your server URL (no trailing slash)
- Check that your account uses PBKDF2 (not Argon2)
- Look for errors in: `~/homebrew/logs/decky-bitwarden/plugin.log`

### Vault is empty
- The plugin only shows login items (type 1)
- Trashed items are filtered out
- Check if your search filter is too restrictive

### Update fails
- Check your internet connection
- Verify the GitHub API is accessible: `curl https://api.github.com/repos/binarygeek119/deck-bitwarden/releases/latest`
- Check logs for specific errors

## Architecture

```
deck-bitwarden/
├── main.py              # Python backend (Bitwarden API + crypto)
├── src/
│   └── index.tsx        # React frontend (UI)
├── .github/
│   └── workflows/
│       └── build.yml    # CI/CD pipeline
├── package.json         # Node dependencies + version
├── requirements.txt     # Python dependencies
└── plugin.json          # Decky metadata
```

### Data Flow
1. Frontend calls `configure()` with credentials
2. Backend stores in settings JSON
3. Frontend calls `login()` 
4. Backend authenticates with Bitwarden API
5. Frontend calls `get_vault()`
6. Backend fetches encrypted vault via `/api/sync`
7. Backend decrypts items locally using AES-256-CBC
8. Frontend displays decrypted items
9. User can copy credentials to clipboard
