## What's New in v0.4.2

### 🔒 Password Censoring
Added security improvement to censor the master password in all log output:
- Added `censor_password()` helper function that masks passwords in logs
- Passwords are shown as `pass****word` format (first/last 4 characters visible)
- Prevents accidental exposure of master password in log files

### Security Improvements
- Master password is now censored in all logging statements
- Enhanced security for sensitive credential handling

### Installation
1. Download `decky-bitwarden-0.4.2.zip` below
2. Extract to `/home/deck/homebrew/plugins/decky-bitwarden/`
3. Restart Decky Loader

### Self-Updater
If you already have v0.4.1 installed, you can use the built-in updater:
1. Open the plugin
2. Click "Check for Updates"
3. Click "Install Update" if available

Full changelog: https://github.com/binarygeek119/deck-bitwarden/blob/main/CHANGELOG.md
