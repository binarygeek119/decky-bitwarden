import {
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  TextField,
  Spinner,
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

const login = callable<[], { success: boolean; error?: string }>("login");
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
async function copyToClipboard(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toaster.toast({ title: `Copied ${label}`, body: text });
  } catch {
    toaster.toast({ title: label, body: text });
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
          const result = await login();
          if (result.success) {
            toaster.toast({ title: "Decky Bitwarden", body: "Logged in!" });
            onLoggedIn();
            return;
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
      
      // Step 2: Attempt login
      const result = await login();
      if (result.success) {
        toaster.toast({ title: "Decky Bitwarden", body: "Logged in!" });
        onLoggedIn();
      } else {
        setError(result.error || "Login failed");
        toaster.toast({
          title: "Login Failed",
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
  const onPasswordChange = useCallback((...args: any[]) => setPassword(extractValue(...args)), []);

  return (
    <PanelSection title="Login">
      <PanelSectionRow>
        <TextField label="Server URL" value={serverUrl} onChange={onServerUrlChange} focusOnMount />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Email" value={email} onChange={onEmailChange} />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField label="Master Password" value={password} onChange={onPasswordChange} bIsPassword />
      </PanelSectionRow>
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

  const cycleFolder = () => {
    const options = ["", "__none__", ...folders.map((f) => f.id)];
    const idx = options.indexOf(selectedFolder);
    const next = options[(idx + 1) % options.length];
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
        <ButtonItem layout="below" onClick={cycleFolder}>
          Folder: {selectedFolderName}
        </ButtonItem>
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

  const handleTestUpdate = async () => {
    console.log("[Decky Bitwarden] Testing update flow...");
    setChecking(true);
    setError("");
    
    try {
      const result = await testUpdateFlow();
      console.log("[Decky Bitwarden] Test result:", result);
      
      if (result.success) {
        toaster.toast({
          title: "✓ Test Passed",
          body: result.message || "Update flow is working correctly",
        });
        
        if (result.details) {
          setUpdateInfo({
            current_version: result.details.current_version,
            latest_version: result.details.latest_version,
            update_available: result.details.update_available,
            download_url: result.details.download_url,
          });
        }
      } else {
        const errorMsg = `Test failed at step '${result.step}': ${result.error}`;
        setError(errorMsg);
        toaster.toast({
          title: "Test Failed",
          body: errorMsg,
        });
      }
    } catch (e: unknown) {
      const errorMsg = e instanceof Error ? e.message : "Test failed";
      setError(errorMsg);
      console.error("[Decky Bitwarden] Test error:", e);
      toaster.toast({
        title: "Test Failed",
        body: errorMsg,
      });
    }
    
    setChecking(false);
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
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={handleTestUpdate} disabled={checking || updating}>
          {checking ? "Testing…" : "🧪 Test Update Flow"}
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

function Content() {
  const [loggedIn, setLoggedIn] = useState(readStoredLogin());
  const [checkingSession, setCheckingSession] = useState(!readStoredLogin());
  const [autoLoginError, setAutoLoginError] = useState("");

  useEffect(() => {
    // Restore session on every plugin open:
    // 1) ask backend (it auto-logs in from settings.json if no token is held),
    // 2) fall back to getVault(), which also auto-logs in and works with older backends.
    const restore = async () => {
      try {
        const status = await isLoggedIn();
        if (status.logged_in) {
          setStoredLogin(true);
          setLoggedIn(true);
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
    try {
      await logout();
    } catch (e) {
      console.error("[Decky Bitwarden] Logout error:", e);
    }
    setStoredLogin(false);
    setLoggedIn(false);
  };

  if (checkingSession) {
    return (
      <PanelSection title="Session">
        <PanelSectionRow>
          <div style={{ fontSize: 12, opacity: 0.7 }}>Restoring session / auto-logging in…</div>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  return (
    <>
      <UpdaterPanel />
      {!loggedIn ? (
        <SettingsPanel
          onLoggedIn={() => {
            setStoredLogin(true);
            setLoggedIn(true);
          }}
          initialError={autoLoginError}
        />
      ) : (
        <>
          <VaultPanel />
          <PanelSection title="Session">
            <PanelSectionRow>
              <ButtonItem layout="below" onClick={handleLogout}>
                Logout
              </ButtonItem>
            </PanelSectionRow>
          </PanelSection>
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
