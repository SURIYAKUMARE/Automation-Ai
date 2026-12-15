"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Plus, RefreshCw, Trash2, Key, X, AlertCircle, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PlatformIcon } from "@/components/platform-icon";
import type { SocialPlatform } from "@/types";
import { cn } from "@/lib/utils";

type Account = {
  id: string;
  platform: SocialPlatform;
  account_name: string;
  account_handle: string | null;
  status: string;
  expires_in_days: number | null;
  last_validated_at: string | null;
};

const providers: { id: SocialPlatform; name: string; tag: string; description: string; permissions: string }[] = [
  {
    id: "instagram",
    name: "Instagram",
    tag: "Creator & Business",
    description: "Connect an Instagram Business or Creator account. Facebook Login requires a linked Page.",
    permissions: "Professional account access and content publishing",
  },
  {
    id: "facebook",
    name: "Facebook",
    tag: "Pages & Video",
    description: "Sign in with the Facebook account that can publish to your Page.",
    permissions: "pages_show_list, pages_read_engagement, pages_manage_posts",
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    tag: "Personal profile",
    description: "Sign in to the LinkedIn profile where you want your posts to appear.",
    permissions: "w_member_social, openid, profile, email",
  },
  {
    id: "youtube",
    name: "YouTube",
    tag: "Channel & Shorts",
    description: "Choose the Google account that manages the YouTube channel you want to upload to.",
    permissions: "https://www.googleapis.com/auth/youtube.upload",
  },
];

function ConnectionError() {
  const params = useSearchParams();
  const error = params.get("error");
  if (!error) return null;
  const target = params.get("reconnectInstagram");
  const page = params.get("reconnectPage");

  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-card p-4 text-sm">
      <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />{error.slice(0, 420)}</p>
      {target && (
        <Button asChild size="sm" variant="outline">
          <a href={"/api/oauth/instagram?accountId=" + encodeURIComponent(target) + (page ? "&pageId=" + encodeURIComponent(page) : "")}>Reconnect Instagram</a>
        </Button>
      )}
    </div>
  );
}

export default function ConnectedAccountsPage() {
  const [accounts, setAccounts] = useState<Account[]>();
  const [waStatus, setWaStatus] = useState<{ online: boolean; label: string } | null>(null);
  const [oauthConfigured, setOauthConfigured] = useState<Partial<Record<SocialPlatform, boolean>>>({});
  const [loadError, setLoadError] = useState(false);
  const [busyAccount, setBusyAccount] = useState("");
  const [reload, setReload] = useState(0);
  const [tokenModalProvider, setTokenModalProvider] = useState<{ id: SocialPlatform; name: string } | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [pageIdInput, setPageIdInput] = useState("");
  const [isSubmittingToken, setIsSubmittingToken] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/accounts", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        setAccounts(data.accounts);
        if (data.oauthConfigured) setOauthConfigured(data.oauthConfigured);
        setLoadError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    fetch("/api/whatsapp/status", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const wa = await response.json();
        if (wa.online && wa.activeSession) {
          setWaStatus({
            online: true,
            label: wa.activeSession.phone ? `+${wa.activeSession.phone}` : wa.activeSession.name || "Connected",
          });
        } else {
          setWaStatus({ online: Boolean(wa.online), label: wa.online ? "Session offline" : "OpenWA offline" });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const error = params.get("error");
    const connected = providers.find((provider) => provider.id === params.get("connected"));
    if (!error && connected) {
      toast.success(`${connected.name} connected successfully!`);
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, []);

  async function updateAccount(account: Account, method: "POST" | "DELETE") {
    if (method === "DELETE" && !window.confirm(`Are you sure you want to disconnect ${account.account_name}?`)) return;
    setBusyAccount(account.id);
    const notice = toast.loading(method === "DELETE" ? `Disconnecting ${account.account_name}...` : `Verifying connection...`);
    try {
      const response = await fetch("/api/accounts", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update this account.");
      if (method === "DELETE") {
        setAccounts((items) => items?.filter((item) => item.id !== account.id));
        toast.success("Account disconnected successfully", { id: notice });
      } else {
        setAccounts((items) =>
          items?.map((item) => (item.id === account.id ? { ...item, last_validated_at: data.lastValidatedAt, status: "active" } : item))
        );
        toast.success(`Verified ${account.account_name} active!`, { id: notice });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update account.", { id: notice });
    } finally {
      setBusyAccount("");
    }
  }

  async function handleConnectWithToken() {
    if (!tokenModalProvider || !tokenInput.trim()) {
      toast.error("Please enter a valid access token or OAuth JSON payload.");
      return;
    }
    setIsSubmittingToken(true);
    const toastId = toast.loading(`Validating ${tokenModalProvider.name} credentials...`);
    try {
      const response = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: tokenModalProvider.id,
          accessToken: tokenInput.trim(),
          ...(pageIdInput.trim() ? { pageId: pageIdInput.trim() } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to validate credentials.");
      const countLabel = data.accountsConnected > 1 ? `${data.accountsConnected} ${tokenModalProvider.name} accounts` : tokenModalProvider.name;
      toast.success(`${countLabel} connected successfully!`, { id: toastId });
      setTokenModalProvider(null);
      setTokenInput("");
      setPageIdInput("");
      setReload((v) => v + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to connect", { id: toastId });
    } finally {
      setIsSubmittingToken(false);
    }
  }

  return (
    <section className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            Social accounts
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Choose a platform and sign in. Your connected accounts appear here.
          </p>
        </div>
      </div>

      <Suspense fallback={null}><ConnectionError /></Suspense>

      {accounts && !loadError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="text-sm">{new Set(accounts.filter(a => a.status === "active").map(a => a.platform)).size} of 4 platforms connected</p>
            {waStatus && (
              <a
                href="/dashboard/whatsapp"
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 hover:bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors"
              >
                <span className={cn("h-2 w-2 rounded-full", waStatus.online ? "bg-emerald-500" : "bg-amber-500")} />
                <span>WhatsApp: {waStatus.label}</span>
              </a>
            )}
          </div>
          {accounts.some(a => a.status === "active") && <Button asChild size="sm"><a href="/dashboard/create-post">Create a post</a></Button>}
        </div>
      )}
      {loadError && (
        <div role="alert" className="flex items-center justify-between p-3.5 rounded-xl border border-destructive/30 bg-destructive/10 text-xs text-destructive">
          <div className="flex items-center gap-2">
            <AlertCircle size={16} />
            <span>Could not load account connections from database.</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => { setLoadError(false); setReload((v) => v + 1); }} className="h-7 text-xs">
            Retry
          </Button>
        </div>
      )}

      {/* Provider Connection Cards */}
      <div className="grid gap-4 md:grid-cols-2">
        {providers.map((provider) => {
          const linked = accounts?.filter((account) => account.platform === provider.id) ?? [];
          const hasActive = linked.some((a) => a.status === "active");

          return (
            <Card key={provider.id} className="rounded-2xl border border-border/70 bg-card shadow-xs overflow-hidden flex flex-col justify-between">
              <div>
                <CardHeader className="flex flex-col items-start justify-between gap-3 pb-3 xl:flex-row">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-background border border-border/80 flex items-center justify-center p-2 shadow-xs">
                      <PlatformIcon platform={provider.id} className="h-6 w-6" />
                    </div>
                    <div>
                      <CardTitle className="text-sm font-bold text-foreground flex items-center gap-2">
                        <span>{provider.name}</span>
                        {hasActive ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            Connected
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full">
                            {loadError ? "Status unavailable" : !accounts ? "Loading…" : linked.length ? "Reconnect needed" : "Not connected"}
                          </span>
                        )}
                      </CardTitle>
                      <CardDescription className="text-[11px] text-muted-foreground">
                        {provider.tag}
                      </CardDescription>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button asChild size="sm" variant={hasActive ? "outline" : "stitch"} className="h-8 text-xs font-semibold rounded-xl">
                      <a aria-label={`Connect a ${provider.name} account`} href={"/api/oauth/" + provider.id}>
                        <Plus size={13} />
                        <span>{hasActive ? "Add account" : linked.length ? "Reconnect" : "Connect"}</span>
                      </a>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTokenModalProvider(provider);
                        setTokenInput("");
                        setPageIdInput("");
                      }}
                      className="h-8 text-xs font-medium rounded-xl border-border/80"
                      aria-label={`Advanced token connection for ${provider.name}`} title="Advanced token connection"
                    >
                      <Key size={13} />
                      <span className="hidden sm:inline">Token</span>
                    </Button>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 pt-0">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {provider.description}
                  </p>
                  {oauthConfigured[provider.id] === false && (
                    <p className="text-[11px] rounded-lg border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 text-amber-600 dark:text-amber-400">
                      1-click OAuth is not configured on this server yet — click <strong>Token</strong> to connect directly with an access token.
                    </p>
                  )}

                  {/* Linked accounts list */}
                  {linked.length > 0 ? (
                    <div className="space-y-2 pt-1">
                      {linked.map((account) => {
                        const isActive = account.status === "active";
                        return (
                          <div
                            key={account.id}
                            className="p-3 rounded-xl border border-border/60 bg-muted/20 space-y-2.5 transition-colors"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="h-7 w-7 rounded-full bg-gradient-to-tr from-indigo-500 to-violet-500 text-white font-bold text-xs flex items-center justify-center shrink-0">
                                  {account.account_name.slice(0, 1).toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-foreground truncate">{account.account_name}</p>
                                  {account.account_handle && (
                                    <p className="text-[10px] text-muted-foreground truncate">{account.account_handle}</p>
                                  )}
                                </div>
                              </div>

                              <Badge
                                variant={isActive ? "success" : "neutral"}
                                className={cn(
                                  "text-[10px] capitalize font-medium rounded-md px-2 py-0.5",
                                  isActive
                                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                                    : "bg-muted text-muted-foreground"
                                )}
                              >
                                {account.platform === "instagram" && account.status === "error" ? "Reconnect needed" : account.status.replaceAll("_", " ")}
                              </Badge>
                            </div>

                            <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-1 border-t border-border/40">
                              <span>
                                {account.last_validated_at
                                  ? `Verified ${new Date(account.last_validated_at).toLocaleDateString()}`
                                  : "Verification pending"}
                              </span>

                              <div className="flex items-center gap-1.5">
                                {account.platform === "instagram" && (
                                  <Button asChild size="sm" variant="outline" className="h-6 text-[10px] px-2 rounded-lg">
                                    <a href={"/api/oauth/instagram?accountId=" + encodeURIComponent(account.id)}>
                                      Reconnect
                                    </a>
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={Boolean(busyAccount)}
                                  onClick={() => void updateAccount(account, "POST")}
                                  className="h-6 text-[10px] px-2 rounded-lg gap-1"
                                >
                                  <RefreshCw size={11} className={busyAccount === account.id ? "animate-spin" : ""} />
                                  Verify
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={Boolean(busyAccount)}
                                  onClick={() => void updateAccount(account, "DELETE")}
                                  className="h-6 text-[10px] px-2 rounded-lg gap-1 text-rose-500 hover:text-rose-600 hover:bg-rose-500/10"
                                >
                                  <Trash2 size={11} />
                                  Disconnect
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-3 px-3 rounded-xl border border-dashed border-border/70 bg-muted/10 text-center">
                      <p className="text-[11px] text-muted-foreground">
                        {loadError ? "Retry to see your accounts." : accounts ? "Your connected account will appear here." : "Loading your accounts…"}
                      </p>
                    </div>
                  )}
                </CardContent>
              </div>

              {/* Card Footer with required scopes */}
              <div className="px-5 py-2.5 bg-muted/30 border-t border-border/50 text-[10px] text-muted-foreground font-mono truncate">
                <details><summary className="cursor-pointer">Publishing permissions</summary><p className="mt-2 whitespace-normal break-words">{provider.permissions}</p></details>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Manual Token Dialog Modal */}
      {tokenModalProvider && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-lg rounded-2xl border border-border/80 bg-card p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-2 border-b border-border/60">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-background border border-border flex items-center justify-center p-1.5">
                  <PlatformIcon platform={tokenModalProvider.id} className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-foreground">Connect {tokenModalProvider.name}</h2>
                  <p className="text-[11px] text-muted-foreground">Direct Access Token or Playground Payload</p>
                </div>
              </div>
              <button
                onClick={() => setTokenModalProvider(null)}
                className="text-muted-foreground hover:text-foreground rounded-lg p-1 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 text-xs text-muted-foreground leading-relaxed space-y-1">
              {tokenModalProvider.id === "youtube" ? (
                <>
                  <p className="font-medium text-foreground">Google OAuth Playground &amp; Access Token:</p>
                  <p>
                    Paste either your raw access token (starting with <code className="text-indigo-600 dark:text-indigo-400 font-mono">ya29...</code>) or the full JSON response from Google OAuth 2.0 Playground. SocialSync automatically detects all your YouTube channels and refreshes active sessions.
                  </p>
                </>
              ) : tokenModalProvider.id === "instagram" ? (
                <>
                  <p className="font-medium text-foreground">Instagram Graph / Business Token:</p>
                  <p>
                    Paste a Meta User Token (<code className="font-mono">instagram_content_publish</code>), a linked Facebook Page Access Token, or an Instagram Business Login token (<code className="font-mono">graph.instagram.com</code>).
                  </p>
                </>
              ) : tokenModalProvider.id === "facebook" ? (
                <>
                  <p className="font-medium text-foreground">Facebook Page / User Token:</p>
                  <p>
                    Paste a Facebook Page Access Token directly or a User Access Token with <code className="font-mono">pages_manage_posts</code> — all managed Pages will be connected automatically.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-medium text-foreground">Official LinkedIn Token:</p>
                  <p>
                    Paste your LinkedIn OAuth 2.0 bearer token (<code className="font-mono">w_member_social</code>). SocialSync validates and connects your member profile automatically.
                  </p>
                </>
              )}
            </div>

            {(tokenModalProvider.id === "facebook" || tokenModalProvider.id === "instagram") && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">Specific Page ID (optional)</label>
                <input
                  type="text"
                  value={pageIdInput}
                  onChange={(e) => setPageIdInput(e.target.value)}
                  placeholder="Leave blank to auto-detect Pages"
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Access Token / JSON</label>
              <textarea
                rows={4}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={
                  tokenModalProvider.id === "youtube"
                    ? 'Paste ya29... token or {"access_token": "ya29...", "refresh_token": "..."}'
                    : "Paste token starting with EAAP... or similar"
                }
                className="w-full rounded-xl border border-input bg-background p-3 text-xs font-mono focus:outline-hidden focus:ring-1 focus:ring-indigo-500 leading-relaxed"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/50">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTokenModalProvider(null)}
                disabled={isSubmittingToken}
                className="rounded-xl h-9 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="stitch"
                size="sm"
                onClick={handleConnectWithToken}
                disabled={isSubmittingToken || !tokenInput.trim()}
                className="rounded-xl h-9 text-xs font-semibold gap-1.5"
              >
                <ShieldCheck size={14} />
                <span>{isSubmittingToken ? "Validating & Connecting..." : "Authorize Channel"}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
