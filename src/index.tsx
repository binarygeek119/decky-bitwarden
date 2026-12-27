import {
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  TextField,
  Spinner,
} from "@decky/ui";
import { callable, definePlugin, toaster } from "@decky/api";
import { useState, useEffect, useCallback } from "react";
import { FaKey } from "react-icons/fa";

// ── typed wrappers around Python backend methods ────────────
const configure = callable<
  [server_url: string, email: string, master_password: string],
  { success: boolean }
>("configure");

const getConfig = callable<
  [],
  { server_url: string; email: string; has_password: boolean }
>("getConfig");

const login = callable<[], { success: boolean; error?: string }>("login");

const getVault = callable<
  [search: string],
  { success: boolean; items?: VaultItem[]; error?: string }
>("getVault");

const checkForUpdate = callable<
  [],
  {
    success: boolean;
    current_version?: string;
    latest_version?: string;
    update_available?: boolean;
    error?: string;
  }
>("checkForUpdate");

const performUpdate = callable<
  [],
  { success: boolean; new_version?: string; requires_restart?: boolean; error?: string }
>("performUpdate");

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
function SettingsPanel({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [serverUrl, setServerUrl] = useState("https://vault.bitwarden.com");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      const config = await getConfig();
      setServerUrl(config.server_url);
      setEmail(config.email);
    })();
  }, []);

  const handleLogin = async () => {
    setLoading(true);
    setError("");
    try {
      await configure(serverUrl, email, password);
      const result = await login();
      if (result.success) {
        toaster.toast({ title: "Decky Bitwarden", body: "Logged in!" });
        onLoggedIn();
      } else {
        setError(result.error || "Login failed");
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Login failed");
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
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={handleLogin} disabled={loading}>
          {loading ? "Logging in…" : "Login"}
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
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<VaultItem | null>(null);

  const loadVault = async (term: string) => {
    setLoading(true);
    const result = await getVault(term);
    setLoading(false);
    if (result.success && result.items) {
      setItems(result.items);
    } else if (result.error) {
      toaster.toast({ title: "Error", body: result.error });
    }
  };

  useEffect(() => {
    loadVault("");
  }, []);

  const handleSearch = (value: string) => {
    setSearch(value);
    loadVault(value);
  };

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
  return (
    <PanelSection title="Vault">
      <PanelSectionRow>
        <TextField label="Search" value={search} onChange={onSearchChange} />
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
  } | null>(null);
  const [error, setError] = useState("");

  const handleCheck = async () => {
    setChecking(true);
    setError("");
    try {
      const result = await checkForUpdate();
      if (result.success) {
        setUpdateInfo({
          current_version: result.current_version!,
          latest_version: result.latest_version!,
          update_available: result.update_available!,
        });
      } else {
        setError(result.error || "Update check failed");
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Update check failed");
    }
    setChecking(false);
  };

  const handleUpdate = async () => {
    setUpdating(true);
    setError("");
    try {
      const result = await performUpdate();
      if (result.success) {
        toaster.toast({
          title: "Update Complete",
          body: `Updated to v${result.new_version}. Please restart Decky.`,
        });
      } else {
        setError(result.error || "Update failed");
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
    setUpdating(false);
  };

  return (
    <PanelSection title="Updates">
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
              <div style={{ color: "#6bff6b", marginTop: 4 }}>Update available!</div>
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
function Content() {
  const [loggedIn, setLoggedIn] = useState(false);

  if (!loggedIn) {
    return <SettingsPanel onLoggedIn={() => setLoggedIn(true)} />;
  }

  return (
    <>
      <VaultPanel />
      <PanelSection title="Session">
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => setLoggedIn(false)}>
            Logout
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
      <UpdaterPanel />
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
