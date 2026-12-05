"use client";

import * as React from "react";
import {
  ShieldCheck,
  Key,
  Lock,
  EyeOff,
  AlertTriangle,
  FileText,
  Trash2,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";

export default function SecuritySettingsPage() {
  const router = useRouter();
  const [purging, setPurging] = React.useState(false);

  const handlePurge = async () => {
    if (!window.confirm("This will revoke all social media tokens, erase unlinked uploads, and sign you out. Continue?")) {
      return;
    }
    setPurging(true);
    try {
      const res = await fetch("/api/profile/purge", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Security purge failed");
      toast.success(data.message || "All authorizations revoked and session terminated.");
      router.push("/login");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not purge account");
      setPurging(false);
    }
  };

  const securityAudits = [
    { title: "AES-256-GCM Token Encryption", status: "Active", desc: "All OAuth tokens encrypted with 32-byte cryptographic key at rest" },
    { title: "Supabase Row Level Security (RLS)", status: "Active", desc: "Server-managed records are scoped to the signed-in account" },
    { title: "Zero Password Architecture", status: "Enforced", desc: "No social media user passwords ever requested or collected" },
    { title: "OAuth State Validation", status: "Active", desc: "OAuth callbacks match short-lived, browser-bound state values" },
  ];

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" />
          Security Architecture & Privacy
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Enterprise cryptographic controls, data isolation policies, and credential security.
        </p>
      </div>

      {/* Security Status Checklist */}
      <Card className="border-border/80">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">System Security Safeguards</CardTitle>
          <CardDescription>Continuous integrity and authentication protection</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {securityAudits.map((item, i) => (
            <div key={i} className="flex items-start justify-between p-3 rounded-lg border border-border/60 bg-accent/20">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  {item.title}
                </p>
                <p className="text-[11px] text-muted-foreground">{item.desc}</p>
              </div>
              <Badge variant="success" className="text-[10px] shrink-0">
                {item.status}
              </Badge>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Account Deletion & Data Purge */}
      <Card className="border-rose-500/30 bg-rose-50/40 dark:bg-rose-950/15">
        <CardHeader className="pb-3">
          <CardTitle className="text-base text-rose-600 dark:text-rose-400 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            Data Deletion &amp; Revocation
          </CardTitle>
          <CardDescription>
            Permanently revoke all social authorizations and purge uploaded media files.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs text-muted-foreground">
          <p>
            Triggering data purge will immediately revoke tokens across LinkedIn, YouTube, Instagram, and Facebook, delete associated media assets in Supabase Storage, and erase all post variants.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="destructive"
              size="sm"
              disabled={purging}
              onClick={() => void handlePurge()}
              className="text-xs gap-1.5"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{purging ? "Revoking & Purging..." : "Purge My Account & Disconnect Channels"}</span>
            </Button>
            <Link href="/privacy" className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium">
              Privacy Policy
            </Link>
            <Link href="/dashboard/profile" className="text-xs text-muted-foreground hover:text-foreground hover:underline">
              Account &amp; Brand Settings
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
