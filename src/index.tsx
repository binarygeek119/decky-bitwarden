import {
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  TextField,
  Spinner,
  Focusable,
} from "@decky/ui";
import { callable, definePlugin, toaster } from "@decky/api";
import { useState, useEffect, useCallback, useRef } from "react";
import { FaKey } from "react-icons/fa";

// ── typed wrappers around Python backend methods ────────────
const configure = callable<
  [server_url: string, email: string, master_password: string],
  { success: boolean; message?: string; error?: string }
>("configure");

const getConfig = callable<
  [],
  { server_url: string; email: string; has_password: boolean }
>("getConfig");

const login = callable<[otp?: string], { success: boolean; error?: string; needs_device_otp?: boolean }>("login");
const isLoggedIn = callable<
  [],
  { logged_in: boolean; auto_login?: boolean; error?: string }
>("isLoggedIn");
const logout = callable<[], { success: boolean }>("logout");

const getVault = callable<
  [search: string, folder_id?: string],
  { success: boolean; items?: VaultItem[]; folders?: { id: string; name: string }[]; offline?: boolean; error?: string }
>("getVault");

const syncVault = callable<
  [],
  { success: boolean; items?: VaultItem[]; folders?: { id: string; name: string }[]; offline?: boolean; error?: string }
>("syncVault");

const getVersion = callable<[], { version: string }>("getVersion");
const copyToClipboardBackend = callable<
  [text: string],
  { success: boolean; method?: string; error?: string }
>("copy_to_clipboard");

const getSecuritySettings = callable<
  [],
  { has_pin: boolean; fingerprint_enabled: boolean; fingerprint_available: boolean }
>("getSecuritySettings");
const setPin = callable<[pin: string], { success: boolean; error?: string }>("setPin");
const clearPin = callable<[], { success: boolean; error?: string }>("clearPin");
const verifyPin = callable<[pin: string], { success: boolean; error?: string }>("verifyPin");
const setFingerprintEnabled = callable<[enabled: boolean], { success: boolean; error?: string }>("setFingerprintEnabled");
const verifyFingerprint = callable<[], { success: boolean; error?: string }>("verifyFingerprint");

const checkForUpdate = callable<
  [],
  {
    success: boolean;
    current_version?: string;
    latest_version?: string;
    update_available?: boolean;
    download_url?: string;
    error?: string;
  }
>("checkForUpdate");

const performUpdate = callable<
  [],
  { success: boolean; new_version?: string; requires_restart?: boolean; error?: string }
>("performUpdate");

const testUpdateFlow = callable<
  [],
  {
    success: boolean;
    message?: string;
    details?: {
      current_version: string;
      latest_version: string;
      update_available: boolean;
      download_url?: string;
    };
    error?: string;
    step?: string;
  }
>("testUpdateFlow");

// ── types ────────────────────────────────────────────────────
interface VaultItem {
  id: string;
  name: string;
  username: string;
  password: string;
  uris: string[];
  favorite: boolean;
}

// ── bulletproof value extraction from Decky TextField onChange ──
// Steam's TextField may call onChange with: a string value, a React event,
// a custom event object, or (value, event) tuple args.
function extractValue(...args: any[]): string {
  for (const e of args) {
    if (e === null || e === undefined) continue;
    if (typeof e === "string") return e;
    if (typeof e === "number") return String(e);
    // Try various event-like shapes
    const candidates = [
      e.target?.value,
      e.currentTarget?.value,
      e.nativeEvent?.target?.value,
      e.detail?.value,
      e.value,
    ];
    for (const c of candidates) {
      if (typeof c === "string") return c;
    }
  }
  return "";
}

// ── clipboard helper (Steam UI is Chromium-based) ───────────
function copyTextFallback(text: string): boolean {
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.left = "-9999px";
    el.style.top = "0";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

async function copyToClipboard(text: string, label: string) {
  const value = String(text ?? "");

  // Prefer backend clipboard (system clipboard via wl-copy/xclip/xsel) so
  // Steam Deck Game Mode gets plain text, not a data: URL.
  try {
    const result = await copyToClipboardBackend(value);
    if (result?.success) {
      toaster.toast({ title: `Copied ${label}`, body: value });
      return;
    }
  } catch {
    // fall through to browser methods
  }

  if (copyTextFallback(value)) {
    toaster.toast({ title: `Copied ${label}`, body: value });
    return;
  }

  try {
    await navigator.clipboard.writeText(value);
    toaster.toast({ title: `Copied ${label}`, body: value });
  } catch {
    toaster.toast({ title: `Copy failed`, body: `Could not copy ${label.toLowerCase()}` });
  }
}

// ── Settings / Login panel ───────────────────────────────────
function SettingsPanel({
  onLoggedIn,
  initialError,
}: {
  onLoggedIn: () => void;
  initialError?: string;
}) {
  const [serverUrl, setServerUrl] = useState("https://vault.bitwarden.com");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError || "");
  const [configLoading, setConfigLoading] = useState(true);
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [autoTried, setAutoTried] = useState(false);
  const [deviceOtp, setDeviceOtp] = useState("");
  const [needsDeviceOtp, setNeedsDeviceOtp] = useState(false);

  const loadConfig = async () => {
    setConfigLoading(true);
    try {
      console.log("[Decky Bitwarden] Loading saved config...");
      const config = await getConfig();
      console.log("[Decky Bitwarden] Config loaded:", config);
      setServerUrl(config.server_url || "https://vault.bitwarden.com");
      setEmail(config.email || "");
      setHasSavedPassword(!!config.has_password);
      return config;
    } catch (e) {
      console.error("[Decky Bitwarden] Failed to load config:", e);
      return null;
    } finally {
      setConfigLoading(false);
    }
  };

  useEffect(() => {
    (async () => {
      const config = await loadConfig();
      // Auto-login when saved credentials exist and we weren't shown a restore error.
      if (!autoTried && !initialError && config?.has_password && config?.email) {
        setAutoTried(true);
        setLoading(true);
        setError("");
        try {
          const result = await login("");
          if (result.success) {
            toaster.toast({ title: "Decky Bitwarden", body: "Logged in!" });
            onLoggedIn();
            return;
          }
          if (result.needs_device_otp) {
            setNeedsDeviceOtp(true);
          }
          setError(result.error || "Auto-login failed. Enter your master password.");
        } catch (e) {
          setError(e instanceof Error ? e.message : "Auto-login failed");
        } finally {
          setLoading(false);
        }
      }
    })();
  }, []);

  const handleLogin = async () => {
    setLoading(true);
    setError("");
    try {
      // Step 1: Save settings first
      const saveResult = await configure(serverUrl, email, password);
      if (!saveResult.success) {
        setError(saveResult.error || "Failed to save settings");
        toaster.toast({
          title: "Settings Save Failed",
          body: saveResult.error || "Could not save settings to disk"
        });
        setLoading(false);
        return;
      }
      
      // Settings saved successfully
      toaster.toast({
        title: "Settings Saved",
        body: "Configuration saved to disk"
      });
      
      // Step 2: Attempt login (including the new-device email code when required)
      const result = await login(needsDeviceOtp ? deviceOtp.trim() : "");
      if (result.success) {
        setNeedsDeviceOtp(false);
        setDeviceOtp("");
        toaster.toast({ title: "Decky Bitwarden", body: "Logged in!" });
        onLoggedIn();
      } else {
        if (result.needs_device_otp) {
          setNeedsDeviceOtp(true);
        }
        setError(result.error || "Login failed");
        toaster.toast({
          title: result.needs_device_otp ? "Verification Required" : "Login Failed",
          body: result.error || "Invalid credentials or connection error"
        });
      }
    } catch (e: unknown) {
      const errorMsg = e instanceof Error ? e.message : "Login failed";
      setError(errorMsg);
      toaster.toast({
        title: "Error",
        body: errorMsg
      });
    }
    setLoading(false);
  };

  // Use useCallback with extractValue for all onChange handlers
  // onChange receives (...args) so we spread all arguments to extractValue
  const onServerUrlChange = useCallback((...args: any[]) => setServerUrl(extractValue(...args)), []);
  const onEmailChange = useCallback((...args: any[]) => setEmail(extractValue(...args)), []);
  const onPasswordChange = useCallback((...args: any[]) => {
    const raw = String(extractValue(...args) ?? "");
    setPassword((prev) => {
      const bullets = (raw.match(/•/g) || []).length;
      const typed = raw.replace(/•/g, "");
      const kept = Math.min(prev.length, bullets);
      if (!typed) return prev.slice(0, kept);
      return prev.slice(0, kept) + typed;
    });
  }, []);
  const onDeviceOtpChange = useCallback((...args: any[]) => setDeviceOtp(extractValue(...args)), []);

  return (
    <PanelSection title="Login">
      <PanelSectionRow>
        <TextField label="Server URL" value={serverUrl} onChange={onServerUrlChange} focusOnMount />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Email" value={email} onChange={onEmailChange} />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Master Password" value={"•".repeat(password.length)} onChange={onPasswordChange} />
      </PanelSectionRow>
      {needsDeviceOtp && (
        <PanelSectionRow>
          <TextField label="Email verification code" value={deviceOtp} onChange={onDeviceOtpChange} />
        </PanelSectionRow>
      )}
      {needsDeviceOtp && (
        <PanelSectionRow>
          <div style={{ fontSize: 11, opacity: 0.7 }}>
            Bitwarden emailed a code for this new device. Enter it and press the button again.
          </div>
        </PanelSectionRow>
      )}
      {hasSavedPassword && !password && (
        <PanelSectionRow>
          <div style={{ fontSize: 11, opacity: 0.7 }}>
            A saved master password is stored encrypted; enter it to log in manually.
          </div>
        </PanelSectionRow>
      )}
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={handleLogin} disabled={loading || configLoading}>
          {loading ? "Logging in…" : configLoading ? "Loading saved config…" : hasSavedPassword && !password ? "Login (use saved password)" : "Login"}
        </ButtonItem>
      </PanelSectionRow>
      {error && (
        <PanelSectionRow>
          <div style={{ color: "#ff6b6b", fontSize: 12, wordBreak: "break-word" }}>
            {error}
          </div>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

// ── Vault panel (search + item detail) ───────────────────────
function VaultPanel() {
  const [items, setItems] = useState<VaultItem[]>([]);
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>(""); // ""=all, "__none__"=no folder
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<VaultItem | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);
  const requestSeq = useRef(0);

  const loadVault = async (term: string, folderId: string = selectedFolder) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    const result = await getVault(term, folderId);
    if (seq !== requestSeq.current) return; // stale response
    setLoading(false);
    if (result.success && result.items) {
      setItems(result.items);
      if (result.folders) setFolders(result.folders);
      setOffline(!!(result as any).offline);
      if ((result as any).offline) {
        toaster.toast({ title: "Offline Mode", body: "Showing cached vault" });
      }
    } else if (result.error) {
      toaster.toast({ title: "Error", body: result.error });
    }
  };

  useEffect(() => {
    loadVault("", "");
  }, []);

  const handleSearch = (value: string) => {
    const term = (value ?? "").toString();
    setSearch(term);
    loadVault(term, selectedFolder);
  };

  const moveFolder = (dir: number) => {
    const options = ["", "__none__", ...folders.map((f) => f.id)];
    const idx = Math.max(0, options.indexOf(selectedFolder));
    const next = options[(idx + dir + options.length) % options.length];
    setSelectedFolder(next);
    loadVault(search, next);
  };

  const selectedFolderName =
    selectedFolder === ""
      ? "All folders"
      : selectedFolder === "__none__"
        ? "No folder"
        : (folders.find((f) => f.id === selectedFolder)?.name || "Folder");

  // Use useCallback with extractValue for the search onChange
  const onSearchChange = useCallback((...args: any[]) => handleSearch(extractValue(...args)), []);

  // ── detail view ──
  if (selected) {
    return (
      <PanelSection title={selected.name}>
        <PanelSectionRow>
          <div>
            <div style={{ fontSize: 11, opacity: 0.6 }}>Username</div>
            <div style={{ wordBreak: "break-all" }}>{selected.username || "—"}</div>
          </div>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => copyToClipboard(selected.username, "Username")}>
            Copy Username
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <div>
            <div style={{ fontSize: 11, opacity: 0.6 }}>Password</div>
            <div style={{ wordBreak: "break-all", fontFamily: "monospace" }}>
              {"•".repeat(Math.min(selected.password?.length || 0, 24))}
            </div>
          </div>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => copyToClipboard(selected.password, "Password")}>
            Copy Password
          </ButtonItem>
        </PanelSectionRow>
        {selected.uris.length > 0 && (
          <>
            <PanelSectionRow>
              <div>
                <div style={{ fontSize: 11, opacity: 0.6 }}>URI</div>
                <div style={{ wordBreak: "break-all", fontSize: 12 }}>
                  {selected.uris[0]}
                </div>
              </div>
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" onClick={() => copyToClipboard(selected.uris[0], "URI")}>
                Copy URI
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => setSelected(null)}>
            ← Back
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  // ── search / list view ──
  const handleSync = async () => {
    setSyncing(true);
    toaster.toast({ title: "Syncing Vault", body: "Fetching latest data..." });
    
    try {
      const result = await syncVault();
      if (result.success && result.items) {
        if (result.folders) setFolders(result.folders);
        setOffline(!!(result as any).offline);
        await loadVault(search, selectedFolder);
        toaster.toast({ 
          title: "✓ Sync Complete", 
          body: (result as any).offline ? "Showing cached vault (offline)" : `Vault synced (${result.items.length} login${result.items.length === 1 ? '' : 's'})` 
        });
      } else {
        toaster.toast({ 
          title: "Sync Failed", 
          body: result.error || "Unknown error" 
        });
      }
    } catch (e: unknown) {
      toaster.toast({ 
        title: "Sync Failed", 
        body: e instanceof Error ? e.message : "Unknown error" 
      });
    }
    
    setSyncing(false);
  };

  return (
    <PanelSection title="Vault">
      {offline && (
        <PanelSectionRow>
          <div style={{ fontSize: 11, opacity: 0.7, color: "#ffcc66" }}>
            Offline: showing cached vault (Sync when online)
          </div>
        </PanelSectionRow>
      )}
      <PanelSectionRow>
        <Focusable style={{ display: "flex", alignItems: "center", gap: 8 }} flow-children="row">
          <Focusable style={{ padding: "8px 14px", background: "#2a2f36", borderRadius: 4, minWidth: 40, textAlign: "center" }} onActivate={() => moveFolder(-1)} onClick={() => moveFolder(-1)}>◀</Focusable>
          <div style={{ flex: 1, textAlign: "center", fontSize: 13 }}>Folder: {selectedFolderName}</div>
          <Focusable style={{ padding: "8px 14px", background: "#2a2f36", borderRadius: 4, minWidth: 40, textAlign: "center" }} onActivate={() => moveFolder(1)} onClick={() => moveFolder(1)}>▶</Focusable>
        </Focusable>
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Search" value={search} onChange={onSearchChange} />
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={handleSync} disabled={syncing || loading}>
          {syncing ? "Syncing…" : "🔄 Sync Vault"}
        </ButtonItem>
      </PanelSectionRow>
      {loading ? (
        <PanelSectionRow>
          <div style={{ display: "flex", justifyContent: "center", padding: 8 }}>
            <Spinner />
          </div>
        </PanelSectionRow>
      ) : items.length === 0 ? (
        <PanelSectionRow>
          <div style={{ textAlign: "center", opacity: 0.5, padding: 8 }}>
            {search ? "No matches found" : "Vault is empty"}
          </div>
        </PanelSectionRow>
      ) : (
        items.map((item) => (
          <PanelSectionRow key={item.id}>
            <ButtonItem layout="below" onClick={() => setSelected(item)}>
              <div>
                <div style={{ fontWeight: "bold" }}>
                  {item.favorite && "⭐ "}
                  {item.name}
                </div>
                <div style={{ fontSize: 12, opacity: 0.7 }}>
                  {item.username || "—"}
                </div>
              </div>
            </ButtonItem>
          </PanelSectionRow>
        ))
      )}
    </PanelSection>
  );
}

// ── updater panel ────────────────────────────────────────────
function UpdaterPanel() {
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{
    current_version: string;
    latest_version: string;
    update_available: boolean;
    download_url?: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [installedVersion, setInstalledVersion] = useState("unknown");

  useEffect(() => {
    getVersion()
      .then((v) => setInstalledVersion(v.version || "unknown"))
      .catch(() => {});
  }, []);

  const handleCheck = async () => {
    setChecking(true);
    setError("");
    console.log("[Decky Bitwarden] Checking for updates...");
    
    try {
      const result = await checkForUpdate();
      console.log("[Decky Bitwarden] Update check result:", result);
      
      if (result.success) {
        setUpdateInfo({
          current_version: result.current_version!,
          latest_version: result.latest_version!,
          update_available: result.update_available!,
          download_url: result.download_url,
        });
        
        if (result.update_available) {
          toaster.toast({
            title: "Update Available!",
            body: `v${result.latest_version} is available (you have v${result.current_version})`,
          });
        } else {
          toaster.toast({
            title: "Up to Date",
            body: `You're running the latest version (v${result.current_version})`,
          });
        }
      } else {
        const errorMsg = result.error || "Update check failed";
        setError(errorMsg);
        toaster.toast({
          title: "Update Check Failed",
          body: errorMsg,
        });
      }
    } catch (e: unknown) {
      const errorMsg = e instanceof Error ? e.message : "Update check failed";
      setError(errorMsg);
      console.error("[Decky Bitwarden] Update check error:", e);
      toaster.toast({
        title: "Update Check Failed",
        body: errorMsg,
      });
    }
    setChecking(false);
  };

  const handleUpdate = async () => {
    setUpdating(true);
    setError("");
    console.log("[Decky Bitwarden] Starting update...");
    
    try {
      const result = await performUpdate();
      console.log("[Decky Bitwarden] Update result:", result);
      
      if (result.success) {
        toaster.toast({
          title: "✓ Update Complete",
          body: `Updated to v${result.new_version}. Please restart Decky Loader.`,
        });
        // Update the display
        setUpdateInfo(prev => prev ? { ...prev, update_available: false, current_version: result.new_version! } : null);
      } else {
        const errorMsg = result.error || "Update failed";
        setError(errorMsg);
        toaster.toast({
          title: "Update Failed",
          body: errorMsg,
        });
      }
    } catch (e: unknown) {
      const errorMsg = e instanceof Error ? e.message : "Update failed";
      setError(errorMsg);
      console.error("[Decky Bitwarden] Update error:", e);
      toaster.toast({
        title: "Update Failed",
        body: errorMsg,
      });
    }
    setUpdating(false);
  };

  return (
    <PanelSection title="Updates">
      <PanelSectionRow>
        <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 8 }}>
          Current version: v{updateInfo?.current_version || installedVersion}
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={handleCheck} disabled={checking || updating}>
          {checking ? "Checking…" : "Check for Updates"}
        </ButtonItem>
      </PanelSectionRow>
      {updateInfo && (
        <PanelSectionRow>
          <div style={{ fontSize: 12 }}>
            <div>Current: v{updateInfo.current_version}</div>
            <div>Latest: v{updateInfo.latest_version}</div>
            {updateInfo.update_available && (
              <div style={{ color: "#6bff6b", marginTop: 4, fontWeight: "bold" }}>
                ✓ Update available!
              </div>
            )}
            {!updateInfo.update_available && (
              <div style={{ color: "#888", marginTop: 4 }}>
                You're up to date
              </div>
            )}
            {updateInfo.download_url && (
              <div style={{ fontSize: 10, opacity: 0.5, marginTop: 4, wordBreak: "break-all" }}>
                URL: {updateInfo.download_url}
              </div>
            )}
          </div>
        </PanelSectionRow>
      )}
      {updateInfo?.update_available && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={handleUpdate} disabled={updating}>
            {updating ? "Updating…" : "Install Update"}
          </ButtonItem>
        </PanelSectionRow>
      )}
      {error && (
        <PanelSectionRow>
          <div style={{ color: "#ff6b6b", fontSize: 12, wordBreak: "break-word" }}>
            {error}
          </div>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

// ── PIN pad ─────────────────────────────────────────────────
function PinPad({
  title,
  message,
  onSubmit,
  onCancel,
  submitLabel = "OK",
}: {
  title: string;
  message?: string;
  onSubmit: (pin: string) => void;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const [pin, setPinValue] = useState("");

  const press = (d: string) => {
    if (d === "back") setPinValue((p) => p.slice(0, -1));
    else if (d === "clear") setPinValue("");
    else if (d === "ok") onSubmit(pin);
    else if (pin.length < 10) setPinValue((p) => p + d);
  };

  const keyStyle: any = {
    padding: "10px 0",
    margin: 4,
    minWidth: 56,
    textAlign: "center",
    background: "#2a2f36",
    borderRadius: 4,
    fontSize: 18,
  };
  const rowStyle: any = { display: "flex", justifyContent: "center" };
  const keys = [
    ["1", "2", "3"],
    ["4", "5", "6"],
    ["7", "8", "9"],
    ["clear", "0", "ok"],
  ];
  const label = (k: string) => (k === "back" ? "⌫" : k === "clear" ? "C" : k === "ok" ? submitLabel : k);

  return (
    <PanelSection title={title}>
      {message && (
        <PanelSectionRow>
          <div style={{ fontSize: 12, opacity: 0.8 }}>{message}</div>
        </PanelSectionRow>
      )}
      <PanelSectionRow>
        <div style={{ textAlign: "center", fontSize: 24, letterSpacing: 6, minHeight: 32 }}>
          {pin.length ? "•".repeat(pin.length) : "----"}
        </div>
      </PanelSectionRow>
      {keys.map((row, i) => (
        <PanelSectionRow key={i}>
          <Focusable style={rowStyle} flow-children="row">
            {row.map((k) => (
              <Focusable
                key={k}
                style={keyStyle}
                onActivate={() => press(k)}
                onClick={() => press(k)}
                // @ts-ignore
                focusable={true}
              >
                {label(k)}
              </Focusable>
            ))}
          </Focusable>
        </PanelSectionRow>
      ))}
      {onCancel && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={onCancel}>
            Cancel
          </ButtonItem>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

// ── root component ───────────────────────────────────────────
const SESSION_KEY = "decky-bitwarden-logged-in";

const readStoredLogin = (): boolean => {
  try {
    return window.sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
};

const setStoredLogin = (value: boolean) => {
  try {
    if (value) window.sessionStorage.setItem(SESSION_KEY, "1");
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // sessionStorage unavailable; backend session state still applies
  }
};

function SecurityPanel({
  onLockNow,
}: {
  onLockNow: () => void;
}) {
  const [settings, setSettings] = useState<{has_pin:boolean; fingerprint_enabled:boolean; fingerprint_available:boolean} | null>(null);
  const [mode, setMode] = useState<"idle"|"set1"|"set2"|"fp">("idle");
  const [firstPin, setFirstPin] = useState("");
  const [msg, setMsg] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDisableFp, setConfirmDisableFp] = useState(false);

  const refresh = async () => {
    try { setSettings(await getSecuritySettings()); } catch (e) { console.error(e); }
  };
  useEffect(() => { refresh(); }, []);

  const startSetPin = () => { setFirstPin(""); setMsg("Enter a new PIN (4-10 digits)."); setMode("set1"); };
  const onPinEntry = async (pin: string) => {
    if (mode === "set1") {
      if (!/^\d{4,10}$/.test(pin)) { setMsg("PIN must be 4-10 digits."); return; }
      setFirstPin(pin);
      setMsg("Enter PIN again to confirm.");
      setMode("set2");
      return;
    }
    if (mode === "set2") {
      if (pin !== firstPin) { setMsg("PINs did not match. Try again."); setMode("set1"); setFirstPin(""); return; }
      const r = await setPin(pin);
      if (r.success) { toaster.toast({ title: "PIN Set", body: "Vault PIN saved." }); setMode("idle"); setMsg(""); refresh(); }
      else { setMsg(r.error || "Failed to set PIN"); setMode("idle"); }
    }
  };

  const doClearPin = async () => {
    if (!confirmClear) { setConfirmClear(true); return; }
    await clearPin();
    toaster.toast({ title: "PIN Cleared", body: "Vault PIN removed." });
    setMsg(""); setMode("idle"); setConfirmClear(false); refresh();
  };

  const toggleFingerprint = async () => {
    if (!settings) return;
    if (settings.fingerprint_enabled && !confirmDisableFp) { setConfirmDisableFp(true); return; }
    const r = await setFingerprintEnabled(!settings.fingerprint_enabled);
    if (!r.success) toaster.toast({ title: "Fingerprint", body: r.error || "Failed" });
    setConfirmDisableFp(false);
    refresh();
  };

  const testFingerprint = async () => {
    setMode("fp");
    setMsg("Place your finger on the sensor...");
    const r = await verifyFingerprint();
    if (r.success) { toaster.toast({ title: "Fingerprint", body: "Fingerprint verified." }); onLockNow(); }
    else { setMsg(r.error || "Fingerprint not recognized."); }
    setMode("idle");
  };

  if (mode === "set1" || mode === "set2") {
    return <PinPad title="Set Vault PIN" message={msg} onSubmit={onPinEntry} onCancel={() => { setMode("idle"); setMsg(""); }} submitLabel={mode === "set1" ? "Next" : "Save"} />;
  }

  return (
    <PanelSection title="Security">
      <PanelSectionRow>
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          PIN: {settings?.has_pin ? "Set" : "Not set"} {settings?.fingerprint_enabled ? " | Fingerprint unlock: On" : ""}
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={startSetPin}>
          {settings?.has_pin ? "Change PIN" : "Set PIN"}
        </ButtonItem>
      </PanelSectionRow>
      {settings?.has_pin && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={doClearPin}>
            {confirmClear ? "Confirm Clear PIN" : "Clear PIN"}
          </ButtonItem>
        </PanelSectionRow>
      )}
      {settings?.has_pin && confirmClear && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => setConfirmClear(false)}>
            Cancel Clear PIN
          </ButtonItem>
        </PanelSectionRow>
      )}
      {settings?.has_pin && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={toggleFingerprint}>
            {settings?.fingerprint_enabled ? (confirmDisableFp ? "Confirm Disable Fingerprint" : "Disable Fingerprint Unlock") : "Enable Fingerprint Unlock"}
          </ButtonItem>
        </PanelSectionRow>
      )}
      {settings?.has_pin && settings?.fingerprint_enabled && confirmDisableFp && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => setConfirmDisableFp(false)}>
            Cancel Disable Fingerprint
          </ButtonItem>
        </PanelSectionRow>
      )}
      {settings?.has_pin && settings?.fingerprint_enabled && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={testFingerprint}>
            {mode === "fp" ? "Waiting for fingerprint..." : "Use Fingerprint"}
          </ButtonItem>
        </PanelSectionRow>
      )}
      {msg && (
        <PanelSectionRow>
          <div style={{ fontSize: 12, color: "#ffcc66" }}>{msg}</div>
        </PanelSectionRow>
      )}
      <PanelSectionRow>
        <div style={{ fontSize: 11, opacity: 0.6 }}>
          Author: binarygeek119
        </div>
      </PanelSectionRow>
    </PanelSection>
  );
}

function Content() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [autoLoginError, setAutoLoginError] = useState("");
  const [security, setSecurity] = useState<{has_pin:boolean; fingerprint_enabled:boolean; fingerprint_available:boolean} | null>(null);
  const [locked, setLocked] = useState(false);
  const [lockMsg, setLockMsg] = useState("");

  const refreshSecurity = async () => {
    try {
      const s = await getSecuritySettings();
      setSecurity(s);
      if (s.has_pin) setLocked(true);
      return s;
    } catch { return null; }
  };

  useEffect(() => {
    const restore = async () => {
      const sec = await refreshSecurity();
      try {
        const status = await isLoggedIn();
        if (status.logged_in) {
          setStoredLogin(true);
          setLoggedIn(true);
          if (sec?.has_pin) setLocked(true);
          return;
        }
        if (status.error) setAutoLoginError(status.error);
      } catch (e) {
        console.log("[Decky Bitwarden] isLoggedIn unavailable, trying getVault", e);
      }
      try {
        const vault = await getVault("");
        if (vault.success) {
          setStoredLogin(true);
          setLoggedIn(true);
          if (sec?.has_pin) setLocked(true);
          return;
        }
        if (vault.error) setAutoLoginError(vault.error);
      } catch (e) {
        console.error("[Decky Bitwarden] Session restore failed:", e);
      }
      setLoggedIn(false);
    };
    restore().finally(() => setCheckingSession(false));
  }, []);

  const handleLogout = async () => {
    try { await logout(); } catch (e) { console.error("[Decky Bitwarden] Logout error:", e); }
    setStoredLogin(false);
    setLoggedIn(false);
    setLocked(false);
  };

  const onPinUnlock = async (pin: string) => {
    const r = await verifyPin(pin);
    if (r.success) { setLocked(false); setLockMsg(""); }
    else setLockMsg(r.error || "Incorrect PIN");
  };

  const fpTriedRef = useRef(false);
  const onFingerprintUnlock = async () => {
    setLockMsg("Place your finger on the sensor...");
    const r = await verifyFingerprint();
    if (r.success) { setLocked(false); setLockMsg(""); fpTriedRef.current = false; }
    else setLockMsg(r.error || "Fingerprint not recognized.");
  };

  useEffect(() => {
    if (loggedIn && locked && security?.fingerprint_enabled && !fpTriedRef.current) {
      fpTriedRef.current = true;
      void onFingerprintUnlock();
    }
    if (!locked) fpTriedRef.current = false;
  }, [loggedIn, locked, security?.fingerprint_enabled]);

  if (checkingSession) {
    return (
      <PanelSection title="Session">
        <PanelSectionRow>
          <div style={{ fontSize: 12, opacity: 0.7 }}>Restoring session / auto-logging in…</div>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  if (loggedIn && locked && security?.has_pin) {
    return (
      <>
        <PinPad title="Vault Locked" message={lockMsg || "Enter PIN to unlock vault."} onSubmit={onPinUnlock} submitLabel="Unlock" />

      </>
    );
  }

  return (
    <>
      <PanelSection title="About">
        <PanelSectionRow>
          <div style={{ fontSize: 12, opacity: 0.8 }}>Decky Bitwarden by binarygeek119</div>
        </PanelSectionRow>
      </PanelSection>
      <UpdaterPanel />
      {!loggedIn ? (
        <SettingsPanel
          onLoggedIn={() => {
            setStoredLogin(true);
            setLoggedIn(true);
            refreshSecurity().then((s)=>{ if (s?.has_pin) setLocked(true); });
          }}
          initialError={autoLoginError}
        />
      ) : (
        <>
          <SecurityPanel onLockNow={() => { if (security?.has_pin) setLocked(true); refreshSecurity(); }} />
          <PanelSection title="Session">
            {security?.has_pin && (
              <PanelSectionRow>
                <ButtonItem layout="below" onClick={() => setLocked(true)}>Lock Vault</ButtonItem>
              </PanelSectionRow>
            )}
            <PanelSectionRow>
              <ButtonItem layout="below" onClick={handleLogout}>
                Logout
              </ButtonItem>
            </PanelSectionRow>
          </PanelSection>
          <VaultPanel />
        </>
      )}
    </>
  );
}

// ── plugin definition ────────────────────────────────────────
export default definePlugin(() => {
  console.log("Decky Bitwarden initializing");

  return {
    name: "Decky Bitwarden",
    titleView: <>"Decky Bitwarden"</>,
    content: <Content />,
    icon: <FaKey />,
    onDismount() {
      console.log("Decky Bitwarden unmounting");
    },
  };
});
