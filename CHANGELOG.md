# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
