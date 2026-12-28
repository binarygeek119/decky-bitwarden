"""
Decky Bitwarden - Backend
Handles Bitwarden / Vaultwarden API authentication, vault sync, and decryption.
"""

import asyncio
import os
import json
import base64
import hashlib
import hmac
import secrets
import time
import uuid
import shutil
import tempfile
import zipfile
import ssl
import re
from contextlib import asynccontextmanager
from typing import Optional

import decky

# Bitwarden's identity server rejects password grants without this header.
BITWARDEN_CLIENT_VERSION = "2026.12.0"

# These are installed into py_modules/ by the build process
import aiohttp
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives import hashes, hmac as crypto_hmac
from cryptography.hazmat.backends import default_backend


def hash_password(password: str, salt: Optional[str] = None, iterations: int = 100_000) -> str:
    """One-way PBKDF2-HMAC-SHA256 verifier, stored as 'iterations:salt:hash'."""
    salt_bytes = base64.b64decode(salt) if salt else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, iterations)
    return f"{iterations}:{base64.b64encode(salt_bytes).decode('ascii')}:{base64.b64encode(digest).decode('ascii')}"


def verify_password_hash(password: str, stored_hash: str) -> bool:
    """Constant-time verification of a stored PBKDF2 password hash."""
    try:
        iterations_s, salt, expected = stored_hash.split(":")
        candidate = hash_password(password, salt, int(iterations_s))
        return hmac.compare_digest(candidate, stored_hash)
    except Exception:
        return False


class Plugin:
    def __init__(self):
        self._session: Optional[aiohttp.ClientSession] = None
        self._insecure_session: bool = False
        self._access_token: Optional[str] = None
        self._logged_out: bool = False
        self._master_key: Optional[bytes] = None
        self._enc_key: Optional[bytes] = None
        self._mac_key: Optional[bytes] = None
        self._kdf_iterations: int = 600_000

    # ── helpers ──────────────────────────────────────────────

    def _config_dir(self) -> str:
        return os.path.join(decky.DECKY_USER_HOME, ".config", "decky-bitwarden")

    def _settings_file(self) -> str:
        # Store config in ~/.config/decky-bitwarden/
        return os.path.join(self._config_dir(), "settings.json")

    def _cache_file(self) -> str:
        return os.path.join(self._config_dir(), "vault_cache.json")

    def _load_cache(self) -> dict:
        try:
            with open(self._cache_file(), "r") as f:
                payload = json.load(f)
            data = payload.get("data")
            if isinstance(data, str) and data:
                decrypted = json.loads(self._decrypt_secret(data))
                # v1: data is a list of items; v2: data is {"items": [...], "folders": [...]}
                if isinstance(decrypted, list):
                    payload["items"] = decrypted
                    payload["folders"] = payload.get("folders", [])
                elif isinstance(decrypted, dict):
                    payload["items"] = decrypted.get("items", [])
                    payload["folders"] = decrypted.get("folders", [])
            if not isinstance(payload.get("items"), list):
                payload["items"] = []
            if not isinstance(payload.get("folders"), list):
                payload["folders"] = []
            return payload
        except Exception:
            return {}

    def _save_cache(self, items: list, folders: Optional[list] = None) -> None:
        try:
            os.makedirs(self._config_dir(), exist_ok=True)
            payload = {
                "version": 2,
                "saved_at": int(time.time()),
                "server_url": self._server_url(),
                "email": (self._load_settings().get("email") or ""),
                "data": self._encrypt_secret(json.dumps({"items": items, "folders": folders or []}, ensure_ascii=False)),
            }
            path = self._cache_file()
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(payload, f)
            os.chmod(path, 0o600)
        except Exception as e:
            decky.logger.error(f"Failed to save vault cache: {e}")

    def _load_settings(self) -> dict:
        try:
            with open(self._settings_file(), "r") as f:
                return json.load(f)
        except Exception:
            return {}

    def _key_file(self) -> str:
        return os.path.join(decky.DECKY_USER_HOME, ".config", "decky-bitwarden", ".key")

    def _get_or_create_key(self) -> bytes:
        """Device-local 256-bit encryption key (0600) used to protect secrets in settings.json."""
        key_path = self._key_file()
        try:
            if os.path.exists(key_path):
                with open(key_path, "r") as f:
                    return base64.b64decode(f.read().strip())
        except Exception as e:
            decky.logger.error(f"Failed to read key file {key_path}: {e}")
        key = secrets.token_bytes(32)
        os.makedirs(os.path.dirname(key_path), exist_ok=True)
        fd = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(base64.b64encode(key).decode("ascii"))
        try:
            os.chmod(key_path, 0o600)
        except Exception:
            pass
        return key

    def _encrypt_secret(self, plaintext: str) -> str:
        key = self._get_or_create_key()
        nonce = secrets.token_bytes(12)
        ciphertext = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), None)
        return base64.b64encode(nonce + ciphertext).decode("ascii")

    def _decrypt_secret(self, token: str) -> str:
        key = self._get_or_create_key()
        raw = base64.b64decode(token)
        return AESGCM(key).decrypt(raw[:12], raw[12:], None).decode("utf-8")

    def _get_master_password(self) -> str:
        """Return the saved master password for local unlock, migrating legacy plaintext on first use."""
        settings = self._load_settings()
        enc = settings.get("master_password_enc")
        if isinstance(enc, str) and enc:
            try:
                pw = self._decrypt_secret(enc)
                if pw:
                    return pw
                decky.logger.error("Decrypted saved master password is empty")
            except Exception as e:
                decky.logger.error(f"Failed to decrypt saved master password: {e}")
        legacy = settings.get("master_password")
        if isinstance(legacy, str) and legacy:
            try:
                settings["password_hash"] = hash_password(legacy)
                settings["master_password_enc"] = self._encrypt_secret(legacy)
                settings.pop("master_password", None)
                self._save_settings(settings)
                decky.logger.info("Migrated plaintext master password to hashed/encrypted storage")
            except Exception as e:
                decky.logger.error(f"Could not migrate plaintext password, using in-memory: {e}")
            return legacy
        return ""

    def _save_settings(self, settings: dict) -> None:
        config_dir = os.path.join(decky.DECKY_USER_HOME, ".config", "decky-bitwarden")
        os.makedirs(config_dir, exist_ok=True)
        path = self._settings_file()
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(settings, f, indent=2)
        os.chmod(path, 0o600)

    @staticmethod
    def _normalize_server_url(value: str) -> str:
        """Clean up duplicated/malformed schemes like 'https://https:/host' from TextField input."""
        url = (value or "").strip()
        use_http = False
        # Repeatedly strip leading scheme prefixes (handles "https:/host", "https://https://host", etc.)
        while True:
            m = re.match(r"^(https?):/*", url, re.IGNORECASE)
            if not m:
                break
            if m.group(1).lower() == "http":
                use_http = True
            url = url[m.end():].strip()
        url = url.lstrip("/").rstrip("/")
        if not url:
            return "https://vault.bitwarden.com"
        return f"{'http' if use_http else 'https'}://{url}"

    def _server_url(self) -> str:
        return self._normalize_server_url(
            self._load_settings().get("server_url", "https://vault.bitwarden.com")
        )

    async def _get_session(self, insecure: bool = False) -> aiohttp.ClientSession:
        if (
            self._session is None
            or self._session.closed
            or (insecure and not self._insecure_session)
        ):
            if self._session is not None and not self._session.closed:
                await self._session.close()
            timeout = aiohttp.ClientTimeout(total=15, connect=10)
            # Verify certificates by default; fall back to unverified only if SteamOS CA setup fails.
            # trust_env=True honours HTTP(S)_PROXY / NO_PROXY if configured on SteamOS.
            connector = (
                aiohttp.TCPConnector(ssl=False) if insecure else aiohttp.TCPConnector()
            )
            self._insecure_session = insecure
            self._session = aiohttp.ClientSession(
                timeout=timeout,
                connector=connector,
                trust_env=True,
                headers={"Bitwarden-Client-Version": BITWARDEN_CLIENT_VERSION},
            )
        return self._session

    @staticmethod
    def _is_ssl_error(exc: Exception) -> bool:
        if isinstance(exc, (aiohttp.ClientSSLError, ssl.SSLError)):
            return True
        msg = str(exc).lower()
        return "ssl" in msg and any(
            word in msg for word in ("certificate", "verification", "ssl:true", "sslcert")
        )

    @asynccontextmanager
    async def _request(self, method: str, url: str, **kwargs):
        """HTTP request with automatic SSL-verification fallback for SteamOS."""
        session = await self._get_session()
        try:
            async with session.request(method, url, **kwargs) as resp:
                yield resp
        except Exception as e:
            if not self._insecure_session and self._is_ssl_error(e):
                decky.logger.warning(
                    f"SSL verification failed for {url}, retrying unverified: {e}"
                )
                session = await self._get_session(insecure=True)
                async with session.request(method, url, **kwargs) as resp:
                    yield resp
            else:
                raise

    def _derive_keys(self, master_key: bytes) -> None:
        """Split the master key into encKey and macKey via HKDF-Expand."""
        self._master_key = master_key
        # HKDF-Expand: T(1) = HMAC-SHA256(PRK, info || 0x01)  (32 bytes)
        h_enc = crypto_hmac.HMAC(master_key, hashes.SHA256(), backend=default_backend())
        h_enc.update(b"enc\x01")
        self._enc_key = h_enc.finalize()

        h_mac = crypto_hmac.HMAC(master_key, hashes.SHA256(), backend=default_backend())
        h_mac.update(b"mac\x01")
        self._mac_key = h_mac.finalize()

    def _decrypt_to_bytes(self, encrypted: str, enc_key: Optional[bytes] = None, mac_key: Optional[bytes] = None) -> Optional[bytes]:
        """Decrypt a Bitwarden cipher string to raw bytes."""
        enc_key = self._enc_key if enc_key is None else enc_key
        mac_key = self._mac_key if mac_key is None else mac_key
        if not encrypted or enc_key is None:
            return None
        try:
            enc_type_s, rest = encrypted.split(".", 1)
            enc_type = int(enc_type_s)
        except Exception:
            return None

        parts = rest.split("|")
        if enc_type == 2:
            if len(parts) == 3:
                iv_b64, data_b64, mac_b64 = parts
            elif len(parts) == 4:
                _key_id, iv_b64, data_b64, mac_b64 = parts
            else:
                return None
            if mac_key is None:
                return None
            try:
                iv = base64.b64decode(iv_b64)
                data = base64.b64decode(data_b64)
                mac = base64.b64decode(mac_b64)
            except Exception:
                return None
            h = crypto_hmac.HMAC(mac_key, hashes.SHA256(), backend=default_backend())
            h.update(iv + data)
            try:
                h.verify(mac)
            except Exception:
                return None
        elif enc_type == 0:
            if len(parts) == 2:
                iv_b64, data_b64 = parts
            elif len(parts) == 3:
                _key_id, iv_b64, data_b64 = parts
            else:
                return None
            try:
                iv = base64.b64decode(iv_b64)
                data = base64.b64decode(data_b64)
            except Exception:
                return None
        else:
            return None

        try:
            cipher = Cipher(algorithms.AES(enc_key), modes.CBC(iv), backend=default_backend())
            decryptor = cipher.decryptor()
            decrypted = decryptor.update(data) + decryptor.finalize()
        except Exception:
            return None

        if not decrypted:
            return b""
        pad_len = decrypted[-1]
        if pad_len < 1 or pad_len > 16 or pad_len > len(decrypted):
            return None
        if decrypted[-pad_len:] != bytes([pad_len]) * pad_len:
            return None
        return decrypted[:-pad_len]

    def _decrypt_cipher_string(self, encrypted: str, enc_key: Optional[bytes] = None, mac_key: Optional[bytes] = None) -> str:
        """Decrypt a Bitwarden cipher string (type 2: AesCbc256_HmacSha256_B64; type 0: AesCbc256_B64)."""
        if not encrypted:
            return ""
        enc_key = self._enc_key if enc_key is None else enc_key
        mac_key = self._mac_key if mac_key is None else mac_key
        if enc_key is None:
            return encrypted
        try:
            enc_type_s, _rest = encrypted.split(".", 1)
            enc_type = int(enc_type_s)
        except Exception:
            return encrypted
        if enc_type not in (0, 2):
            return f"[unsupported enc type {enc_type}]"
        raw = self._decrypt_to_bytes(encrypted, enc_key, mac_key)
        if raw is None:
            # Keep raw encrypted only when keys missing; otherwise signal failure.
            if not encrypted.startswith(("0.", "2.")):
                return encrypted
            return "[decryption error]"
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            return "[decryption error]"

    def _keys_for_cipher(self, cipher: dict) -> tuple:
        """Return (enc_key, mac_key) for a cipher, decrypting per-item key when present."""
        ck = cipher.get("key")
        if ck and isinstance(ck, str) and ck.startswith(("0.", "2.")):
            sym = self._decrypt_to_bytes(ck)
            if sym and len(sym) == 64:
                return sym[:32], sym[32:]
            if sym and len(sym) == 32:
                return sym, self._mac_key
        return self._enc_key, self._mac_key

    # ── public API (called from frontend via @decky/api) ─────

    async def configure(self, server_url: str, email: str, master_password: str) -> dict:
        """Save configuration settings to disk."""
        try:
            settings = self._load_settings()
            settings["server_url"] = self._normalize_server_url(server_url)
            settings["email"] = email
            if master_password:
                settings["password_hash"] = hash_password(master_password)
                settings["master_password_enc"] = self._encrypt_secret(master_password)
                settings.pop("master_password", None)
            if "device_id" not in settings:
                settings["device_id"] = str(uuid.uuid4())
            self._save_settings(settings)
            decky.logger.info(f"Settings saved to: {self._settings_file()}")
            return {"success": True, "message": "Settings saved successfully"}
        except Exception as e:
            decky.logger.error(f"Failed to save settings: {e}")
            return {"success": False, "error": f"Failed to save settings: {str(e)}"}

    async def get_config(self) -> dict:
        try:
            settings = self._load_settings()
            return {
                "server_url": self._server_url(),
                "email": settings.get("email", ""),
                "has_password": bool(self._get_master_password()),
            }
        except Exception as e:
            decky.logger.error(f"get_config error: {e}", exc_info=True)
            settings = self._load_settings()
            return {
                "server_url": settings.get("server_url", "https://vault.bitwarden.com"),
                "email": settings.get("email", ""),
                "has_password": bool(settings.get("master_password_enc") or settings.get("master_password")),
            }

    async def login(self, otp: str = "") -> dict:
        settings = self._load_settings()
        server_url = self._server_url()
        email = settings.get("email", "")
        master_password = self._get_master_password()
        device_id = settings.get("device_id", str(uuid.uuid4()))

        decky.logger.info(f"Login: using config from {self._settings_file()}")

        # Validate settings - if anything looks like an object or is empty, fail early
        if not email or not isinstance(email, str) or not master_password or not isinstance(master_password, str):
            decky.logger.error(f"Login: invalid credentials (email={repr(email)}, password_set={bool(master_password)})")
            return {"success": False, "error": "Please configure your credentials first"}

        # Check for [object Object] bug
        if email == "[object Object]" or master_password == "[object Object]":
            decky.logger.error("Login: credentials contain [object Object], TextField fix not working")
            return {"success": False, "error": "Credentials corrupted ([object Object]). Please re-enter."}

        if not server_url or not server_url.startswith("http"):
            decky.logger.error(f"Login: invalid server URL: {repr(server_url)}")
            return {"success": False, "error": "Invalid server URL. Please reconfigure."}

        decky.logger.info(f"Login: starting for {email} on {server_url}")

        try:
            # 1. Pre-login: get KDF parameters
            # Bitwarden uses /identity/accounts/prelogin; some Vaultwarden setups use /api/accounts/prelogin.
            decky.logger.info("Login: step 1/4 - prelogin request")
            prelogin = None
            last_error = ""
            for path in ("/identity/accounts/prelogin", "/api/accounts/prelogin"):
                url = f"{server_url}{path}"
                try:
                    async with self._request("POST", url, json={"email": email}) as resp:
                        if resp.status == 200:
                            prelogin = await resp.json()
                            decky.logger.info(f"Login: prelogin succeeded at {url}")
                            break
                        body = (await resp.text())[:200]
                        last_error = f"{url} returned HTTP {resp.status}: {body}"
                        decky.logger.warning(f"Login: prelogin failed at {url} ({resp.status}): {body}")
                        if resp.status != 404:
                            break
                except asyncio.TimeoutError:
                    last_error = f"{url} timed out"
                    decky.logger.error(f"Login: {last_error}")
                except Exception as e:
                    last_error = f"{url}: {type(e).__name__}: {e}"
                    decky.logger.error(f"Login: prelogin network error: {last_error}")
            if prelogin is None:
                return {"success": False, "error": f"Cannot reach server for pre-login: {last_error}"}

            kdf_type = prelogin.get("kdf", 0)
            if kdf_type != 0:
                decky.logger.error(f"Login: unsupported KDF type: {kdf_type}")
                return {"success": False, "error": f"Unsupported KDF type ({kdf_type}). Only PBKDF2-SHA256 is supported."}

            iterations = prelogin.get("kdfIterations", 600_000)
            self._kdf_iterations = iterations
            decky.logger.info(f"Login: step 2/4 - deriving keys (iterations={iterations})")

            # 2. Derive master key
            master_key = hashlib.pbkdf2_hmac(
                "sha256",
                master_password.encode("utf-8"),
                email.lower().encode("utf-8"),
                iterations,
            )
            self._derive_keys(master_key)

            # 3. Hash the master key for the password grant
            decky.logger.info("Login: step 3/4 - hashing master key")
            password_hash = base64.b64encode(
                hashlib.pbkdf2_hmac(
                    "sha256",
                    master_key,
                    master_password.encode("utf-8"),
                    1,
                )
            ).decode("utf-8")

            # 4. OAuth token request
            decky.logger.info("Login: step 4/4 - OAuth token request")
            try:
                async with self._request(
                    "POST",
                    f"{server_url}/identity/connect/token",
                    data={
                        "grant_type": "password",
                        "username": email,
                        "password": password_hash,
                        "scope": "api offline_access",
                        "client_id": "desktop",
                        "deviceType": 21,  # Linux
                        "deviceName": "decky-bitwarden",
                        "deviceIdentifier": device_id,
                        **({"NewDeviceOtp": otp.strip()} if isinstance(otp, str) and otp.strip() else {}),
                    },
                ) as resp:
                    if resp.status != 200:
                        body = await resp.text()
                        decky.logger.error(f"Login: OAuth failed ({resp.status}): {body[:200]}")
                        needs_device_otp = False
                        message = f"Login failed ({resp.status})"
                        try:
                            err = json.loads(body)
                            desc = str(err.get("error_description") or "")
                            detail = str((err.get("ErrorModel") or {}).get("Message") or desc)
                            if err.get("error") == "device_error" and (
                                "new device" in desc.lower() or "device verification" in desc.lower()
                            ):
                                needs_device_otp = True
                                if isinstance(otp, str) and otp.strip():
                                    message = "Invalid or expired verification code."
                                else:
                                    message = "Bitwarden sent a verification code to your email for this new device."
                            elif detail:
                                message = f"Login failed: {detail}"
                        except Exception:
                            pass
                        return {"success": False, "error": message, "needs_device_otp": needs_device_otp}
                    auth = await resp.json()
            except asyncio.TimeoutError:
                decky.logger.error("Login: OAuth request timed out")
                return {"success": False, "error": "Login timed out. Try again."}
            except Exception as e:
                decky.logger.error(f"Login: OAuth network error: {e}")
                return {"success": False, "error": f"Login request failed: {e}"}

            self._access_token = auth["access_token"]
            self._logged_out = False
            decky.logger.info("Login: SUCCESS")
            return {"success": True}

        except Exception as e:
            decky.logger.error(f"Login: unexpected error: {e}")
            return {"success": False, "error": str(e)}

    async def sync_vault(self) -> dict:
        """Explicitly sync the vault from the server and return all items."""
        decky.logger.info("sync_vault: starting explicit vault sync")
        result = await self.get_vault("")
        if result["success"]:
            item_count = len(result.get("items", []))
            decky.logger.info(f"sync_vault: SUCCESS - {item_count} items")
        else:
            decky.logger.error(f"sync_vault: FAILED - {result.get('error')}")
        return result

    def _cached_vault(self, search: str = "", folder_id: str = "", error: str = "") -> Optional[dict]:
        cache = self._load_cache()
        items = cache.get("items") or []
        folders = cache.get("folders") or []
        if not items and not folders:
            return None
        search_lower = search.lower() if search else ""
        if folder_id == "__none__":
            items = [i for i in items if not i.get("folderId")]
        elif folder_id:
            items = [i for i in items if i.get("folderId") == folder_id]
        if search_lower:
            items = [
                i for i in items
                if search_lower in " ".join([
                    str(i.get("name", "")),
                    str(i.get("username", "")),
                    *[str(u) for u in (i.get("uris") or [])],
                ]).lower()
            ]
        return {
            "success": True,
            "items": items,
            "folders": folders,
            "offline": True,
            "cached_at": cache.get("saved_at"),
            "error": error or "Offline: showing cached vault",
        }

    async def get_vault(self, search: str = "", folder_id: str = "") -> dict:
        """Return decrypted login items, optionally filtered by search term and folder."""
        if not self._access_token:
            decky.logger.info("get_vault: no active token, auto-logging in from settings")
            result = await self.login()
            if not result["success"]:
                decky.logger.error(f"get_vault: auto-login failed: {result.get('error')}")
                cached = self._cached_vault(search, folder_id, result.get("error", ""))
                return cached or result

        server_url = self._server_url()

        try:
            headers = {"Authorization": f"Bearer {self._access_token}"}

            try:
                async with self._request("GET", f"{server_url}/api/sync", headers=headers) as resp:
                    if resp.status == 401:
                        decky.logger.info("get_vault: token expired, re-logging in")
                        login_result = await self.login()
                        if not login_result["success"]:
                            cached = self._cached_vault(search, folder_id, login_result.get("error", ""))
                            return cached or login_result
                        headers = {"Authorization": f"Bearer {self._access_token}"}
                        async with self._request("GET", f"{server_url}/api/sync", headers=headers) as resp2:
                            if resp2.status != 200:
                                cached = self._cached_vault(search, folder_id, f"Sync failed ({resp2.status})")
                                return cached or {"success": False, "error": f"Sync failed ({resp2.status})"}
                            sync_data = await resp2.json()
                    elif resp.status != 200:
                        cached = self._cached_vault(search, folder_id, f"Sync failed ({resp.status})")
                        return cached or {"success": False, "error": f"Sync failed ({resp.status})"}
                    else:
                        sync_data = await resp.json()
            except asyncio.TimeoutError:
                decky.logger.error("get_vault: sync request timed out")
                self._access_token = None
                cached = self._cached_vault(search, folder_id, "Vault sync timed out")
                return cached or {"success": False, "error": "Vault sync timed out. Please try again."}
            except Exception as e:
                decky.logger.error(f"get_vault: network error: {e}")
                self._access_token = None
                cached = self._cached_vault(search, folder_id, f"Cannot reach server: {e}")
                return cached or {"success": False, "error": f"Cannot reach server: {e}"}

            # If sync provides a protected symmetric key, decrypt it with the stretched master key.
            try:
                profile = sync_data.get("profile") or {}
                protected_key = profile.get("key")
                if protected_key and isinstance(protected_key, str):
                    stretched_enc, stretched_mac = self._enc_key, self._mac_key
                    sym = self._decrypt_to_bytes(protected_key)
                    if sym and len(sym) == 64:
                        self._enc_key, self._mac_key = sym[:32], sym[32:]
                        decky.logger.info("get_vault: using decrypted profile symmetric key")
                    elif sym and len(sym) == 32:
                        # older/alternate form; keep stretched mac
                        self._enc_key = sym
                        decky.logger.info("get_vault: using decrypted 32-byte profile key")
                    else:
                        self._enc_key, self._mac_key = stretched_enc, stretched_mac
            except Exception as e:
                decky.logger.warning(f"get_vault: could not decrypt profile key: {e}")

            folders = []
            for f in (sync_data.get("folders") or []):
                if f.get("deletedDate"):
                    continue
                fid = f.get("id", "")
                fname = self._decrypt_cipher_string(f.get("name", ""))
                if fid:
                    folders.append({"id": fid, "name": fname or "Unnamed folder"})
            folders.sort(key=lambda x: x["name"].lower())

            # Some server versions omit ciphers from /api/sync; fall back to /api/ciphers.
            ciphers = sync_data.get("ciphers") or []
            if not isinstance(ciphers, list) and isinstance(ciphers, dict):
                ciphers = list(ciphers.values())
            if not ciphers:
                decky.logger.info("get_vault: no ciphers in /api/sync, trying /api/ciphers")
                extra = []
                continuation = None
                for _ in range(10):
                    params = {"continuationToken": continuation} if continuation else None
                    try:
                        async with self._request("GET", f"{server_url}/api/ciphers", headers=headers, params=params) as resp:
                            if resp.status != 200:
                                decky.logger.warning(f"get_vault: /api/ciphers returned {resp.status}")
                                break
                            page = await resp.json()
                    except Exception as e:
                        decky.logger.warning(f"get_vault: /api/ciphers failed: {e}")
                        break
                    data = page.get("data") or []
                    if isinstance(data, list):
                        extra.extend(data)
                    continuation = page.get("continuationToken")
                    if not continuation:
                        break
                ciphers = extra

            type_counts: dict = {}
            for c in ciphers:
                t = str(c.get("type"))
                type_counts[t] = type_counts.get(t, 0) + 1
            decky.logger.info(
                f"get_vault: sync keys={sorted(sync_data.keys())}, ciphers={len(ciphers)}, types={type_counts}"
            )

            all_items = []
            decrypt_failures = 0
            search_lower = search.lower() if search else ""

            for cipher in ciphers:
                # type 1 = login (accept int or string)
                if str(cipher.get("type")) != "1":
                    continue
                if cipher.get("deletedDate"):
                    continue

                enc_key, mac_key = self._keys_for_cipher(cipher)
                name = self._decrypt_cipher_string(cipher.get("name", ""), enc_key, mac_key)
                login_data = cipher.get("login") or {}
                username = self._decrypt_cipher_string(login_data.get("username", ""), enc_key, mac_key)
                password = self._decrypt_cipher_string(login_data.get("password", ""), enc_key, mac_key)
                uris_raw = login_data.get("uris") or []
                uris = [self._decrypt_cipher_string(u.get("uri", ""), enc_key, mac_key) for u in uris_raw]

                if any(
                    isinstance(v, str) and ("decryption error" in v or "MAC verification failed" in v)
                    for v in (name, username, password) + tuple(uris)
                ):
                    decrypt_failures += 1

                all_items.append(
                    {
                        "id": cipher["id"],
                        "name": name,
                        "username": username,
                        "password": password,
                        "uris": uris,
                        "folderId": cipher.get("folderId"),
                        "favorite": cipher.get("favorite", False),
                    }
                )

            # Sort: favorites first, then alphabetical
            all_items.sort(key=lambda i: (not i["favorite"], i["name"].lower()))
            self._save_cache(all_items, folders)
            decky.logger.info(f"get_vault: cached {len(all_items)} login items (decrypt_failures={decrypt_failures})")
            if decrypt_failures:
                decky.logger.warning(
                    "get_vault: some fields failed decryption (wrong symmetric key or unsupported cipher format)"
                )

            items = all_items
            if folder_id == "__none__":
                items = [i for i in items if not i.get("folderId")]
            elif folder_id:
                items = [i for i in items if i.get("folderId") == folder_id]
            if search_lower:
                items = [
                    i for i in items
                    if search_lower in " ".join([i.get("name", ""), i.get("username", "")] + (i.get("uris") or [])).lower()
                ]

            return {"success": True, "items": items, "folders": folders}

        except Exception as e:
            decky.logger.error(f"Decky Bitwarden vault error: {e}")
            return {"success": False, "error": str(e)}

    # ── updater ───────────────────────────────────────────────

    def _get_current_version(self) -> str:
        try:
            with open(os.path.join(decky.DECKY_PLUGIN_DIR, "package.json"), "r") as f:
                pkg = json.load(f)
                return pkg.get("version", "0.0.0")
        except Exception:
            return "0.0.0"

    async def get_version(self) -> dict:
        """Return the currently installed plugin version."""
        return {"version": self._get_current_version()}

    async def check_for_update(self) -> dict:
        """Check GitHub releases for a newer version."""
        try:
            decky.logger.info("Checking for updates...")
            async with self._request(
                "GET",
                "https://api.github.com/repos/binarygeek119/deck-bitwarden/releases/latest",
                headers={
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "decky-bitwarden-updater",
                },
            ) as resp:
                if resp.status != 200:
                    error_text = (await resp.text())[:200]
                    decky.logger.error(f"GitHub API error ({resp.status}): {error_text}")
                    return {"success": False, "error": f"GitHub API error ({resp.status}): {error_text}"}
                release = await resp.json()

            latest_tag = release.get("tag_name", "").lstrip("v")
            current = self._get_current_version()
            
            decky.logger.info(f"Current version: {current}, Latest version: {latest_tag}")

            if not latest_tag:
                return {"success": False, "error": "No release found"}

            # Simple version comparison (assumes semver)
            def parse_version(v: str) -> tuple:
                return tuple(int(x) for x in v.split("."))

            try:
                is_newer = parse_version(latest_tag) > parse_version(current)
            except Exception as e:
                decky.logger.error(f"Version comparison error: {e}")
                is_newer = latest_tag != current

            download_url = release.get("assets", [{}])[0].get("browser_download_url", "")
            decky.logger.info(f"Update available: {is_newer}, Download URL: {download_url}")

            return {
                "success": True,
                "current_version": current,
                "latest_version": latest_tag,
                "update_available": is_newer,
                "download_url": download_url,
            }
        except Exception as e:
            decky.logger.error(f"Decky Bitwarden update check error: {e}", exc_info=True)
            return {"success": False, "error": f"{type(e).__name__}: {e}"}

    async def perform_update(self) -> dict:
        """Download and install the latest release."""
        try:
            decky.logger.info("Decky Bitwarden: starting update")

            # 1. Get latest release info
            update_info = await self.check_for_update()
            if not update_info["success"]:
                return update_info
            if not update_info["update_available"]:
                return {"success": False, "error": "Already up to date"}

            download_url = update_info["download_url"]
            if not download_url:
                return {"success": False, "error": "No download URL found"}

            # 2. Download the zip
            async with self._request("GET", download_url) as resp:
                if resp.status != 200:
                    return {"success": False, "error": f"Download failed ({resp.status})"}
                zip_data = await resp.read()

            # 3. Extract to a temp directory
            with tempfile.TemporaryDirectory() as tmp_dir:
                zip_path = os.path.join(tmp_dir, "update.zip")
                with open(zip_path, "wb") as f:
                    f.write(zip_data)

                with zipfile.ZipFile(zip_path, "r") as zip_ref:
                    zip_ref.extractall(tmp_dir)

                # Find the plugin directory inside the zip
                # It's typically named "decky-bitwarden" or similar
                plugin_dir_name = None
                for item in os.listdir(tmp_dir):
                    item_path = os.path.join(tmp_dir, item)
                    if os.path.isdir(item_path) and "decky-bitwarden" in item.lower():
                        plugin_dir_name = item
                        break

                if not plugin_dir_name:
                    # Fallback: look for a directory with package.json
                    for item in os.listdir(tmp_dir):
                        item_path = os.path.join(tmp_dir, item)
                        if os.path.isdir(item_path):
                            pkg_path = os.path.join(item_path, "package.json")
                            if os.path.exists(pkg_path):
                                plugin_dir_name = item
                                break

                if not plugin_dir_name:
                    return {"success": False, "error": "Could not find plugin directory in zip"}

                extracted_dir = os.path.join(tmp_dir, plugin_dir_name)

                # 4. Copy new files to plugin directory
                # Preserve settings
                settings_file = self._settings_file()
                settings_backup = os.path.join(tmp_dir, "settings_backup.json")
                if os.path.exists(settings_file):
                    shutil.copy2(settings_file, settings_backup)

                # Remove old plugin files (but keep the directory)
                for item in os.listdir(decky.DECKY_PLUGIN_DIR):
                    item_path = os.path.join(decky.DECKY_PLUGIN_DIR, item)
                    if os.path.isdir(item_path):
                        shutil.rmtree(item_path)
                    elif item != ".keep":
                        os.remove(item_path)

                # Copy new files
                for item in os.listdir(extracted_dir):
                    src = os.path.join(extracted_dir, item)
                    dst = os.path.join(decky.DECKY_PLUGIN_DIR, item)
                    if os.path.isdir(src):
                        shutil.copytree(src, dst)
                    else:
                        shutil.copy2(src, dst)

                # Restore settings
                if os.path.exists(settings_backup):
                    shutil.copy2(settings_backup, settings_file)

            decky.logger.info(f"Decky Bitwarden: updated to {update_info['latest_version']}")
            return {
                "success": True,
                "new_version": update_info["latest_version"],
                "requires_restart": True,
            }

        except Exception as e:
            decky.logger.error(f"Decky Bitwarden update error: {e}")
            return {"success": False, "error": str(e)}

    async def test_update_flow(self) -> dict:
        """Test the update flow without actually installing."""
        try:
            decky.logger.info("Testing update flow...")
            
            # Test 1: Check for updates
            update_info = await self.check_for_update()
            if not update_info["success"]:
                return {"success": False, "error": f"Update check failed: {update_info.get('error')}", "step": "check"}
            
            decky.logger.info(f"Update check successful: {update_info}")
            
            # Test 2: Validate download URL
            if update_info.get("update_available") and update_info.get("download_url"):
                download_url = update_info["download_url"]
                decky.logger.info(f"Testing download URL: {download_url}")
                
                # Test if URL is accessible (HEAD request)
                async with self._request("HEAD", download_url) as response:
                    if response.status != 200:
                        return {"success": False, "error": f"Download URL not accessible (status {response.status})", "step": "download"}
                
                decky.logger.info("Download URL is accessible")
            
            return {
                "success": True,
                "message": "Update flow test passed",
                "details": {
                    "current_version": update_info.get("current_version"),
                    "latest_version": update_info.get("latest_version"),
                    "update_available": update_info.get("update_available", False),
                    "download_url": update_info.get("download_url")
                }
            }
        
        except Exception as e:
            decky.logger.error(f"Update flow test failed: {e}")
            return {"success": False, "error": str(e), "step": "unknown"}

    # ── frontend callable aliases (Decky uses exact method names) ──
    async def getConfig(self) -> dict:
        return await self.get_config()

    async def isLoggedIn(self) -> dict:
        return await self.is_logged_in()

    async def getVault(self, search: str = "", folder_id: str = "") -> dict:
        return await self.get_vault(search, folder_id)

    async def syncVault(self) -> dict:
        return await self.sync_vault()

    async def getVersion(self) -> dict:
        return await self.get_version()

    async def checkForUpdate(self) -> dict:
        return await self.check_for_update()

    async def performUpdate(self) -> dict:
        return await self.perform_update()

    async def testUpdateFlow(self) -> dict:
        return await self.test_update_flow()

    async def getSecuritySettings(self) -> dict:
        return await self.get_security_settings()

    async def setPin(self, pin: str) -> dict:
        return await self.set_pin(pin)

    async def clearPin(self) -> dict:
        return await self.clear_pin()

    async def verifyPin(self, pin: str) -> dict:
        return await self.verify_pin(pin)

    async def setFingerprintEnabled(self, enabled: bool) -> dict:
        return await self.set_fingerprint_enabled(enabled)

    async def verifyFingerprint(self) -> dict:
        return await self.verify_fingerprint()

    async def copy_to_clipboard(self, text: str = "") -> dict:
        """Copy text to system clipboard (best-effort on SteamOS)."""
        import subprocess, shutil, os
        data = (text or "")
        if not isinstance(data, str):
            data = str(data)
        payload = data.encode("utf-8")

        env = os.environ.copy()
        # Best-effort: ensure clipboard tools can reach the gamescope session
        env.setdefault("DISPLAY", ":0")
        env.setdefault("WAYLAND_DISPLAY", "wayland-0")
        if not env.get("XDG_RUNTIME_DIR"):
            uid = os.getuid()
            runtime = f"/run/user/{uid}"
            if os.path.isdir(runtime):
                env["XDG_RUNTIME_DIR"] = runtime
        if not env.get("DBUS_SESSION_BUS_ADDRESS") and env.get("XDG_RUNTIME_DIR"):
            bus = os.path.join(env["XDG_RUNTIME_DIR"], "bus")
            if os.path.exists(bus):
                env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={bus}"

        cmds = []
        for name, cmd in [
            ("wl-copy", ["wl-copy"]),
            ("xclip", ["xclip", "-selection", "clipboard"]),
            ("xsel", ["xsel", "--clipboard", "--input"]),
        ]:
            if shutil.which(name):
                cmds.append((name, cmd))
        if not cmds:
            return {"success": False, "error": "No clipboard tool found (wl-copy/xclip/xsel)"}

        last_err = None
        for name, cmd in cmds:
            try:
                r = subprocess.run(cmd, input=payload, capture_output=True, timeout=5, env=env)
                if r.returncode == 0:
                    return {"success": True, "method": name}
                last_err = (r.stderr or b"").decode(errors="ignore").strip() or f"{name} exit {r.returncode}"
            except Exception as e:
                last_err = f"{name}: {e}"
        return {"success": False, "error": last_err or "Copy failed"}

    # ── session state ─────────────────────────────────────────

    def _has_saved_credentials(self) -> bool:
        settings = self._load_settings()
        email = settings.get("email")
        return (
            isinstance(email, str) and bool(email.strip())
            and bool(self._get_master_password())
        )

    async def is_logged_in(self) -> dict:
        """Return session state, auto-logging in from settings.json when no token is held."""
        try:
            if self._access_token:
                decky.logger.info("is_logged_in: active session present")
                return {"logged_in": True}
            if self._logged_out:
                decky.logger.info("is_logged_in: user logged out explicitly")
                return {"logged_in": False}
            if not self._has_saved_credentials():
                decky.logger.info("is_logged_in: no saved credentials")
                return {"logged_in": False}
            decky.logger.info("Auto-login: attempting session restore from saved settings")
            result = await self.login()
            decky.logger.info(f"Auto-login: result success={result.get('success')}")
            return {
                "logged_in": bool(result.get("success")),
                "auto_login": True,
                "error": result.get("error"),
            }
        except Exception as e:
            decky.logger.error(f"is_logged_in error: {e}", exc_info=True)
            return {"logged_in": False, "error": f"{type(e).__name__}: {e}"}

    async def logout(self) -> dict:
        """Clear the active session; saved configuration is retained."""
        self._access_token = None
        self._master_key = None
        self._enc_key = None
        self._mac_key = None
        self._logged_out = True
        decky.logger.info("Logout: cleared active session")
        return {"success": True}

    # ── security (PIN / fingerprint) ─────────────────────────

    async def get_security_settings(self) -> dict:
        s = self._load_settings()
        return {
            "has_pin": bool(s.get("pin_hash")),
            "fingerprint_enabled": bool(s.get("fingerprint_enabled")),
            "fingerprint_available": bool(shutil.which("fprintd-verify")),
        }

    async def set_pin(self, pin: str) -> dict:
        pin = (pin or "").strip()
        if not pin.isdigit() or len(pin) < 4 or len(pin) > 10:
            return {"success": False, "error": "PIN must be 4-10 digits"}
        s = self._load_settings()
        s["pin_hash"] = hash_password(pin)
        self._save_settings(s)
        decky.logger.info("PIN set")
        return {"success": True}

    async def clear_pin(self) -> dict:
        s = self._load_settings()
        s.pop("pin_hash", None)
        s["fingerprint_enabled"] = False
        self._save_settings(s)
        decky.logger.info("PIN cleared")
        return {"success": True}

    async def verify_pin(self, pin: str) -> dict:
        s = self._load_settings()
        h = s.get("pin_hash")
        if not h:
            return {"success": True}
        ok = verify_password_hash((pin or "").strip(), h)
        return {"success": ok, "error": None if ok else "Incorrect PIN"}

    async def set_fingerprint_enabled(self, enabled: bool) -> dict:
        s = self._load_settings()
        if enabled and not s.get("pin_hash"):
            return {"success": False, "error": "Set a PIN first"}
        if enabled and not shutil.which("fprintd-verify"):
            return {"success": False, "error": "Fingerprint verification (fprintd) not available on this device"}
        s["fingerprint_enabled"] = bool(enabled)
        self._save_settings(s)
        return {"success": True}

    async def verify_fingerprint(self) -> dict:
        """Best-effort fingerprint verification via fprintd-verify."""
        if not shutil.which("fprintd-verify"):
            return {"success": False, "error": "Fingerprint verification (fprintd) not available on this device"}
        user = os.environ.get("USER") or os.environ.get("LOGNAME") or "deck"
        try:
            proc = await asyncio.create_subprocess_exec(
                "fprintd-verify", user,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            try:
                out, _ = await asyncio.wait_for(proc.communicate(), timeout=30)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.communicate()
                return {"success": False, "error": "Fingerprint verification timed out"}
            text = (out or b"").decode(errors="ignore").lower()
            if proc.returncode == 0 or "verify-match" in text:
                return {"success": True}
            if "no devices available" in text or "no enrolled fingers" in text:
                return {"success": False, "error": "No fingerprint device/enrollment found"}
            return {"success": False, "error": "Fingerprint not recognized"}
        except Exception as e:
            return {"success": False, "error": f"Fingerprint error: {e}"}

    # ── lifecycle ─────────────────────────────────────────────

    async def _migration(self):
        """Migrate settings from old Decky location to ~/.config/decky-bitwarden/"""
        old_settings_file = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json")
        new_settings_file = self._settings_file()

        if os.path.exists(old_settings_file) and not os.path.exists(new_settings_file):
            try:
                os.makedirs(os.path.dirname(new_settings_file), exist_ok=True)
                shutil.copy2(old_settings_file, new_settings_file)
                decky.logger.info(f"Migrated settings from {old_settings_file} to {new_settings_file}")
            except Exception as e:
                decky.logger.error(f"Failed to migrate settings: {e}")

    async def _main(self):
        decky.logger.info("Decky Bitwarden starting")
        decky.logger.info(f"Config stored in: {self._settings_file()}")
        await self._migration()

    async def _unload(self):
        if self._session and not self._session.closed:
            await self._session.close()
        decky.logger.info("Decky Bitwarden unloaded")

    async def _uninstall(self):
        decky.logger.info("Decky Bitwarden uninstalled")
