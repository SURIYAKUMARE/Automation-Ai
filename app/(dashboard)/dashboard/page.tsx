"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { addDays, format, isSameDay, startOfDay } from "date-fns";
import { ArrowRight, ArrowUpRight, CalendarDays, Check, CircleAlert, Clock3, Copy, FilePenLine, Image, Link2, MessageCircle, Plus, RefreshCw, Sparkles, Video } from "lucide-react";
import { toast } from "sonner";
import { ALL_RATHINAM_HASHTAGS, RATHINAM_CORE_HASHTAGS } from "@/lib/branding/rathinam";
import { cn } from "@/lib/utils";

type Summary = {
  published: number; scheduled: number; pending: number; failed: number; connectedAccounts: number;
  upcoming: { scheduled_for: string }[];
  recent: { id: string; title: string | null; status: string; updated_at: string }[];
};

const metrics = [
  { key: "published", label: "Published", href: "history", icon: Check },
  { key: "scheduled", label: "Scheduled", href: "calendar", icon: CalendarDays },
  { key: "pending", label: "Awaiting review", href: "approvals", icon: Clock3 },
  { key: "failed", label: "Failed", href: "history?status=failed", icon: CircleAlert },
  { key: "connectedAccounts", label: "Connected accounts", href: "accounts", icon: Link2 },
] as const;

const shortcuts = [
  { href: "caption-studio", label: "Caption Studio", icon: Sparkles },
  { href: "whatsapp", label: "WhatsApp", icon: MessageCircle },
  { href: "media", label: "Media Library", icon: Image },
  { href: "scripts", label: "Script Studio", icon: Video },
] as const;

export default function OverviewPage() {
  const [summary, setSummary] = useState<Summary>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const from = startOfDay(new Date()).toISOString();
    fetch("/api/dashboard/summary?from=" + encodeURIComponent(from), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setSummary(await response.json());
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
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
    try { await navigator.clipboard.writeText(tags.join(" ")); toast.success("Hashtags copied."); }
    catch { toast.error("Could not copy hashtags."); }
  }

  return (
    <div className="space-y-6">
      <section className="workspace-hero grid gap-9 lg:grid-cols-[1.35fr_1fr] lg:items-end">
        <div>
          <p className="text-sm font-medium text-[#d8f66c]">{format(today, "EEEE, MMMM d")}</p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-6xl">Publishing overview</h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-white/70 sm:text-base">See what’s scheduled, review recent posts, or start something new.</p>
          <Link href="/dashboard/create-post" className="mt-7 inline-flex items-center gap-2 rounded-xl bg-[#d8f66c] px-4 py-3 text-sm font-semibold text-[#16231b] transition hover:bg-[#e5ffa1]">
            <Plus size={18} /> Create post
          </Link>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {shortcuts.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={"/dashboard/" + href} className="group flex min-h-20 flex-col justify-between gap-3 rounded-xl border border-white/15 bg-white/5 p-3.5 text-sm font-medium hover:bg-white/10 sm:p-4">
              <div className="flex items-center justify-between"><Icon size={18} className="text-[#d8f66c]" /><ArrowUpRight size={16} className="text-white/50 group-hover:text-white" /></div>
              {label}
            </Link>
          ))}
        </div>
      </section>

      {failed && <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 text-sm">
        <span>Could not load workspace metrics.</span>
        <button type="button" className="inline-flex items-center gap-2 font-semibold text-primary" onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>
          <RefreshCw size={16} />Retry
        </button>
      </div>}

      <section aria-label="Publishing metrics" aria-busy={!summary && !failed} className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-5">
        {metrics.map(({ key, href, label, icon: Icon }) => (
          <Link href={"/dashboard/" + href} key={key} className="saas-card-interactive flex min-w-0 flex-col gap-3 p-4 sm:p-5">
            <div className="flex items-center justify-between"><Icon size={19} className={cn("text-primary", key === "failed" && summary?.failed && "text-destructive")} /><ArrowUpRight size={15} className="text-muted-foreground" /></div>
            <p className="text-3xl font-semibold tabular-nums tracking-tight">{summary?.[key] ?? "—"}</p>
            <p className="text-sm font-medium text-muted-foreground">{label}</p>
          </Link>
        ))}
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_1fr]">
        <section className="saas-card p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-xl font-semibold tracking-tight">Next seven days</h2>
              {summary && <p className="mt-1 text-sm text-muted-foreground">{total ? total + " scheduled " + (total === 1 ? "post" : "posts") : "No posts scheduled this week"}</p>}</div>
            <Link className="flex items-center gap-1 text-sm font-semibold text-primary" href="/dashboard/calendar">Calendar <ArrowRight size={15} /></Link>
          </div>
          {summary ? <div className="mt-7 grid grid-cols-7 gap-2" aria-label="Schedule by day">
            {schedule.map(({ date, count }, index) => (
              <div key={date.toISOString()} aria-label={format(date, "EEEE, MMM d") + ", " + count + " scheduled"} className="text-center">
                <div className="flex h-28 items-end rounded-lg bg-muted p-1 sm:h-36">
                  <div className={cn("w-full rounded-md text-xs font-semibold text-primary-foreground", count ? "flex items-start justify-center bg-primary pt-1.5" : "bg-border")}
                    style={{ height: count ? Math.max(16, count / max * 100) + "%" : "3px" }}>{count || ""}</div>
                </div>
                <p className={cn("mt-2 text-xs", index === 0 ? "font-semibold text-primary" : "text-muted-foreground")}>{format(date, "EEE")}</p>
                <p className="mt-0.5 text-sm font-medium">{format(date, "d")}</p>
              </div>
            ))}
          </div> : <p className="py-10 text-sm text-muted-foreground">{failed ? "Schedule unavailable" : "Loading schedule…"}</p>}
        </section>

        <section className="saas-card p-5 sm:p-7">
          <div className="flex items-center justify-between gap-2"><h2 className="text-xl font-semibold tracking-tight">Recent activity</h2>
            <Link className="flex shrink-0 items-center gap-1 text-sm font-semibold text-primary" href="/dashboard/history">History <ArrowRight size={15} /></Link>
          </div>
          {summary?.recent.length ? <ul className="mt-4 divide-y divide-border">
            {summary.recent.map((post) => (
              <li key={post.id}>
                <Link href={post.status === "draft" ? "/dashboard/create-post?draft=" + post.id : "/dashboard/history?post=" + post.id}
                  className="group flex items-center gap-3 rounded-lg py-3.5 hover:text-primary">
                  <span className="hidden rounded-lg bg-muted p-2 text-muted-foreground sm:block"><FilePenLine size={16} /></span>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{post.title || "Untitled post"}</p>
                    {post.updated_at && <time className="text-xs text-muted-foreground" dateTime={post.updated_at}>{format(new Date(post.updated_at), "MMM d, h:mm a")}</time>}</div>
                  <span className={cn("rounded-full bg-muted px-2.5 py-1 text-xs capitalize text-muted-foreground", post.status === "published" && "bg-accent text-accent-foreground", post.status.includes("fail") && "text-destructive")}>{post.status.replaceAll("_", " ")}</span>
                </Link>
              </li>
            ))}
          </ul> : <p className="py-12 text-sm text-muted-foreground">{summary ? "Your recent posts will appear here." : failed ? "Recent activity unavailable." : "Loading activity…"}</p>}
        </section>
      </div>

      <details className="saas-card p-5 sm:px-7">
        <summary className="cursor-pointer text-sm font-semibold">Rathinam Technical Campus hashtags</summary>
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted" onClick={() => void copy(RATHINAM_CORE_HASHTAGS)}><Copy size={15} />Copy core tags</button>
          <button className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted" onClick={() => void copy(ALL_RATHINAM_HASHTAGS)}><Copy size={15} />Copy all tags</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">{ALL_RATHINAM_HASHTAGS.slice(0, 14).map((tag) => (
          <button type="button" key={tag} className="rounded-full bg-muted px-3 py-1 text-xs hover:bg-accent" onClick={() => void copy([tag])}>{tag}</button>
        ))}</div>
      </details>
    </div>
  );
}
