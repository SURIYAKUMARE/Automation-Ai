"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { addDays, format, isSameDay, startOfDay } from "date-fns";
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  CircleAlert,
  Clock3,
  Copy,
  FilePenLine,
  Hash,
  Image as ImageIcon,
  Link2,
  MessageCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { PlatformIcon } from "@/components/platform-icon";
import { ALL_RATHINAM_HASHTAGS, RATHINAM_CORE_HASHTAGS, RATHINAM_DEFAULT_AUTO_TAGS } from "@/lib/branding/rathinam";
import { cn } from "@/lib/utils";
import type { SocialPlatform } from "@/types";

type Summary = {
  published: number;
  scheduled: number;
  pending: number;
  failed: number;
  connectedAccounts: number;
  upcoming: { scheduled_for: string }[];
  recent: { id: string; title: string | null; status: string; updated_at: string }[];
};

type AccountItem = { id: string; platform: SocialPlatform; account_name: string; status: string };
type WaStatus = { online: boolean; activeSession: { name: string; phone?: string } | null };

const metrics = [
  { key: "published", label: "Published", href: "history", icon: Check },
  { key: "scheduled", label: "Scheduled", href: "calendar", icon: CalendarDays },
  { key: "pending", label: "Awaiting review", href: "approvals", icon: Clock3 },
  { key: "failed", label: "Needs attention", href: "history?status=failed", icon: CircleAlert },
  { key: "connectedAccounts", label: "Connected accounts", href: "accounts", icon: Link2 },
] as const;

const shortcuts = [
  { href: "caption-studio", label: "AI Caption Studio", sub: "Long captions + RTC", icon: Sparkles },
  { href: "whatsapp", label: "OpenWA WhatsApp", sub: "Cloud device link", icon: MessageCircle },
  { href: "media", label: "Media Library", sub: "Photos & Reels", icon: ImageIcon },
  { href: "scripts", label: "Script Studio", sub: "YouTube & IG hooks", icon: Video },
] as const;

const channels = [
  { id: "instagram" as const, name: "Instagram", format: "Photos, Reels & Carousels" },
  { id: "facebook" as const, name: "Facebook", format: "Pages, Albums & Video" },
  { id: "linkedin" as const, name: "LinkedIn", format: "Profiles, Multi-Image & Video" },
  { id: "youtube" as const, name: "YouTube", format: "1080p Videos & Shorts" },
];

export default function OverviewPage() {
  const [summary, setSummary] = useState<Summary>();
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [waStatus, setWaStatus] = useState<WaStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const from = startOfDay(new Date()).toISOString();
    fetch("/api/dashboard/summary?from=" + encodeURIComponent(from), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setSummary(await response.json());
        setFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });

    fetch("/api/accounts", { signal: controller.signal })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.accounts && !controller.signal.aborted) {
          setAccounts((data.accounts as AccountItem[]).filter((a) => a.status === "active"));
        }
      })
      .catch(() => {});

    fetch("/api/whatsapp/status", { signal: controller.signal })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && !controller.signal.aborted) setWaStatus(data);
      })
      .catch(() => {});

    return () => controller.abort();
  }, [attempt]);

  const today = startOfDay(new Date());
  const schedule = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(today, index);
    const count = summary?.upcoming.filter((post) => isSameDay(date, new Date(post.scheduled_for))).length ?? 0;
    return { date, count };
  });
  const max = Math.max(1, ...schedule.map((day) => day.count));
  const total = schedule.reduce((sum, day) => sum + day.count, 0);

  async function copy(tags: readonly string[]) {
    try { await navigator.clipboard.writeText(tags.join(" ")); toast.success("RTC hashtags copied."); }
    catch { toast.error("Could not copy hashtags."); }
  }

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="workspace-hero grid gap-8 lg:grid-cols-[1.35fr_1fr] lg:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#d6f46e]">{format(today, "EEEE, MMMM d")}</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-5xl">Workspace Overview</h1>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-white/75 sm:text-base">
            Auto-publish professional long-form posts with official <span className="font-mono text-[#d6f46e]">#RathinamTechnicalCampus</span> hashtags across Instagram, Facebook, LinkedIn, YouTube &amp; hosted WhatsApp.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link href="/dashboard/create-post" className="hero-accent-cta inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition">
              <Plus size={17} /> Create post
            </Link>
            <Link href="/dashboard/accounts" className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-white/10">
              Manage channels <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {shortcuts.map(({ href, label, sub, icon: Icon }) => (
            <Link key={href} href={"/dashboard/" + href} className="group flex min-h-20 flex-col justify-between gap-2 rounded-2xl border border-white/15 bg-white/5 p-3.5 transition hover:bg-white/10 sm:p-4">
              <div className="flex items-center justify-between">
                <Icon size={17} className="text-[#d6f46e]" />
                <ArrowUpRight size={15} className="text-white/45 transition group-hover:text-white" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{label}</p>
                <p className="text-[11px] text-white/60">{sub}</p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {failed && (
        <div role="alert" className="flex items-center justify-between gap-4 rounded-2xl border border-destructive/30 bg-card p-4 text-sm">
          <span>Could not load workspace metrics.</span>
          <button type="button" className="inline-flex items-center gap-2 font-semibold text-primary" onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>
            <RefreshCw size={16} /> Retry
          </button>
        </div>
      )}

      {/* Channel Readiness Strip */}
      <section aria-label="Channel readiness" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {channels.map((ch) => {
          const connectedCount = accounts.filter((a) => a.platform === ch.id).length;
          return (
            <Link key={ch.id} href="/dashboard/accounts" className="saas-card-interactive flex items-center gap-3 p-3.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 p-1.5">
                <PlatformIcon platform={ch.id} className="size-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-foreground">{ch.name}</p>
                <p className={cn("mt-0.5 flex items-center gap-1.5 text-[11px]", connectedCount > 0 ? "text-emerald-700 dark:text-emerald-400 font-medium" : "text-muted-foreground")}>
                  <span className={cn("size-1.5 rounded-full shrink-0", connectedCount > 0 ? "bg-emerald-500" : "bg-amber-500")} />
                  {connectedCount > 0 ? `${connectedCount} ready` : "Connect"}
                </p>
              </div>
            </Link>
          );
        })}
        <Link href="/dashboard/whatsapp" className="saas-card-interactive col-span-2 flex items-center gap-3 p-3.5 sm:col-span-1">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 p-1.5">
            <PlatformIcon platform="whatsapp" className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-foreground">WhatsApp</p>
            <p className={cn("mt-0.5 flex items-center gap-1.5 text-[11px]", waStatus?.online && waStatus.activeSession ? "text-emerald-700 dark:text-emerald-400 font-medium" : "text-muted-foreground")}>
              <span className={cn("size-1.5 rounded-full shrink-0", waStatus?.online && waStatus.activeSession ? "bg-emerald-500" : "bg-amber-500")} />
              {waStatus?.online && waStatus.activeSession ? "OpenWA ready" : waStatus?.online ? "Link phone" : "Cloud setup"}
            </p>
          </div>
        </Link>
      </section>

      {/* Metrics Row */}
      <section aria-label="Publishing metrics" aria-busy={!summary && !failed} className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {metrics.map(({ key, href, label, icon: Icon }) => (
          <Link href={"/dashboard/" + href} key={key} className="saas-card-interactive flex min-w-0 flex-col gap-2.5 p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className={cn("flex size-8 items-center justify-center rounded-lg bg-accent text-accent-foreground", key === "failed" && summary?.failed && "bg-destructive/10 text-destructive")}>
                <Icon size={16} />
              </span>
              <ArrowUpRight size={15} className="text-muted-foreground" />
            </div>
            <p className="text-3xl font-bold tabular-nums tracking-tight text-foreground">{summary?.[key] ?? "—"}</p>
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
          </Link>
        ))}
      </section>

      {/* Schedule + Recent Activity */}
      <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_1fr]">
        <section className="saas-card p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-foreground">Next seven days</h2>
              {summary && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {total ? `${total} scheduled ${total === 1 ? "post" : "posts"} queued for automatic dispatch` : "No posts scheduled this week yet"}
                </p>
              )}
            </div>
            <Link className="flex items-center gap-1 text-xs font-semibold text-primary hover:underline" href="/dashboard/calendar">
              Calendar <ArrowRight size={14} />
            </Link>
          </div>
          {summary ? (
            <div className="mt-6 grid grid-cols-7 gap-2" aria-label="Schedule by day">
              {schedule.map(({ date, count }, index) => (
                <div key={date.toISOString()} aria-label={format(date, "EEEE, MMM d") + ", " + count + " scheduled"} className="text-center">
                  <div className="flex h-28 items-end rounded-xl bg-muted/70 p-1 sm:h-36">
                    <div
                      className={cn("w-full rounded-lg text-xs font-bold tabular-nums text-primary-foreground transition-all", count ? "flex items-start justify-center bg-primary pt-1.5" : "bg-border")}
                      style={{ height: count ? Math.max(18, (count / max) * 100) + "%" : "3px" }}
                    >
                      {count || ""}
                    </div>
                  </div>
                  <p className={cn("mt-2 text-[11px]", index === 0 ? "font-bold text-primary" : "text-muted-foreground")}>{format(date, "EEE")}</p>
                  <p className="mt-0.5 text-xs font-semibold tabular-nums text-foreground">{format(date, "d")}</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-10 text-sm text-muted-foreground">{failed ? "Schedule unavailable" : "Loading schedule…"}</p>
          )}
        </section>

        <section className="saas-card p-5 sm:p-7">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold tracking-tight text-foreground">Recent activity</h2>
            <Link className="flex shrink-0 items-center gap-1 text-xs font-semibold text-primary hover:underline" href="/dashboard/history">
              History <ArrowRight size={14} />
            </Link>
          </div>
          {summary?.recent.length ? (
            <ul className="mt-4 divide-y divide-border">
              {summary.recent.map((post) => (
                <li key={post.id}>
                  <Link
                    href={post.status === "draft" ? "/dashboard/create-post?draft=" + post.id : "/dashboard/history?post=" + post.id}
                    className="group flex items-center gap-3 py-3.5 transition hover:text-primary"
                  >
                    <span className="hidden rounded-lg bg-muted p-2 text-muted-foreground sm:block"><FilePenLine size={15} /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground group-hover:text-primary">{post.title || "Untitled post"}</p>
                      {post.updated_at && (
                        <time className="text-xs text-muted-foreground" dateTime={post.updated_at}>
                          {format(new Date(post.updated_at), "MMM d, h:mm a")}
                        </time>
                      )}
                    </div>
                    <span className={cn("rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium capitalize text-muted-foreground", post.status === "published" && "bg-accent text-accent-foreground", post.status.includes("fail") && "bg-destructive/10 text-destructive")}>
                      {post.status.replaceAll("_", " ")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-12 text-sm text-muted-foreground">{summary ? "Your recent posts will appear here." : failed ? "Recent activity unavailable." : "Loading activity…"}</p>
          )}
        </section>
      </div>

      {/* Mandatory RTC Hashtags Quick Access */}
      <section className="saas-card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <Hash size={16} />
            </span>
            <div>
              <h2 className="text-sm font-bold text-foreground">Rathinam Technical Campus Auto-Hashtags</h2>
              <p className="text-xs text-muted-foreground">Automatically included across AI captions, automatic uploads, and published posts.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted transition" onClick={() => void copy(RATHINAM_CORE_HASHTAGS)}>
              <Copy size={13} /> Copy core tags
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:brightness-110 transition" onClick={() => void copy(ALL_RATHINAM_HASHTAGS)}>
              <Copy size={13} /> Copy all {ALL_RATHINAM_HASHTAGS.length} tags
            </button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-1.5">
          {RATHINAM_DEFAULT_AUTO_TAGS.map((tag) => (
            <button type="button" key={tag} className="rounded-lg border border-primary/20 bg-accent px-2.5 py-1 font-mono text-xs font-medium text-accent-foreground transition hover:brightness-95" onClick={() => void copy([tag])}>
              {tag}
            </button>
          ))}
          {ALL_RATHINAM_HASHTAGS.filter((t) => !(RATHINAM_DEFAULT_AUTO_TAGS as readonly string[]).includes(t)).slice(0, 8).map((tag) => (
            <button type="button" key={tag} className="rounded-lg bg-muted px-2.5 py-1 font-mono text-xs text-muted-foreground transition hover:bg-accent hover:text-accent-foreground" onClick={() => void copy([tag])}>
              {tag}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
