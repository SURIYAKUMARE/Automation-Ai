"use client";

import * as React from "react";
import Link from "next/link";
import {
  Sparkles,
  Share2,
  ShieldCheck,
  ArrowRight,
  TrendingUp,
  Clock,
  Layers,
  Copy,
  Check,
  Sun,
  Moon,
  Video,
  MessageCircle,
  Hash,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformIcon } from "@/components/platform-icon";
import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";

export default function LandingPage() {
  const { theme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = React.useState<"instagram" | "linkedin" | "youtube" | "facebook" | "whatsapp">("instagram");
  const [copied, setCopied] = React.useState(false);

  const platforms = [
    { id: "instagram", name: "Instagram", type: "Reels & Carousel", api: "Meta Graph API v23.0" },
    { id: "linkedin", name: "LinkedIn", type: "Posts, Multi-Image & Video", api: "LinkedIn REST API" },
    { id: "youtube", name: "YouTube", type: "1080p Video & Shorts", api: "YouTube Data API v3" },
    { id: "facebook", name: "Facebook", type: "Pages, Albums & Reels", api: "Meta Graph API v23.0" },
    { id: "whatsapp", name: "WhatsApp", type: "Hosted Cloud Dispatch", api: "OpenWA Cloud Gateway" },
  ] as const;

  const features = [
    {
      icon: Sparkles,
      title: "Long Professional AI Copy",
      desc: "Multimodal Gemini & OpenAI pipeline writes rich 180–280 word captions tailored to photos, carousels, and video frames in English, Tamil, or Tanglish.",
    },
    {
      icon: Hash,
      title: "Automatic RTC Hashtags",
      desc: "Official #RathinamTechnicalCampus, #RTC, #RTCCoimbatore, and community hashtags are injected automatically across every AI generation and published post.",
    },
    {
      icon: Share2,
      title: "4-Platform Auto-Publishing",
      desc: "Direct official OAuth adapters for Instagram, Facebook, LinkedIn, and YouTube with automatic token refresh, retries, and receipt reconciliation.",
    },
    {
      icon: MessageCircle,
      title: "Cloud-Hosted OpenWA",
      desc: "Multi-device WhatsApp linking and direct media delivery powered by a persistent cloud OpenWA gateway—never tied to a local laptop.",
    },
    {
      icon: Video,
      title: "Built-In Media Engine",
      desc: "Normalizes WebP and portrait images, converts 1–10 photos into 1080p MP4 slideshows for YouTube, and transcodes WebM clips to H.264 MP4.",
    },
    {
      icon: ShieldCheck,
      title: "Resilient Queue & History",
      desc: "PostgreSQL job queue executes every destination independently, isolates failures, prevents duplicate submissions, and logs verified live permalinks.",
    },
  ];

  const previewContent = {
    instagram: {
      account: "Rathinam Technical Campus",
      handle: "@rathinamtechnicalcampus",
      caption:
        "Innovation thrives when engineering curiosity meets real-world execution on campus.\n\nAcross our labs and collaborative studios at Rathinam Technical Campus, Coimbatore, students are turning bold prototypes into deployable solutions—combining AI workflows, full-stack engineering, and strong teamwork.\n\nEvery showcase reflects dedicated mentorship, hands-on learning, and a community driven to build what comes next. Explore our latest highlights and share your favorite moment below.\n\n#RathinamTechnicalCampus #RTC #RTCCoimbatore #RathinamGroup #LifeAtRathinam #Coimbatore",
      engagement: "Carousel & Reels Ready",
    },
    linkedin: {
      account: "Rathinam Technical Campus",
      handle: "Coimbatore · Engineering & Innovation",
      caption:
        "Consistent, high-quality communication connects great campus achievements with recruiters, alumni, and industry partners.\n\nWith SocialSync AI, teams upload photos or videos once and publish deeply researched, platform-native updates across LinkedIn, Instagram, Facebook, and YouTube—backed by official OAuth publishing and independent retry tracking.\n\nEvery post preserves accurate visual grounding, structured storytelling, and official campus branding without hours of manual reformatting.\n\n#RathinamTechnicalCampus #RTC #RTCCoimbatore #RathinamGroup #LifeAtRathinam #Coimbatore",
      engagement: "REST & Multi-Image API",
    },
    youtube: {
      account: "Rathinam Technical Campus",
      handle: "YouTube Channel · 1080p MP4",
      caption:
        "Go inside the latest innovation highlights from Rathinam Technical Campus, Coimbatore. This release covers key project milestones, student collaboration, and practical engineering takeaways captured directly from our campus sessions.\n\nSubscribe to stay updated with future symposium recaps, placement stories, and technical workshops.\n\n#RathinamTechnicalCampus #RTC #RTCCoimbatore #RathinamGroup #LifeAtRathinam #Coimbatore",
      engagement: "Resumable Upload v3",
    },
    facebook: {
      account: "Rathinam Technical Campus",
      handle: "Official Facebook Page",
      caption:
        "Celebrating the energy, creativity, and dedication of our student community at Rathinam Technical Campus!\n\nFrom hands-on technical demonstrations to collaborative stage moments, every event brings learners, mentors, and families closer together across Coimbatore. Browse the highlights and tag your friends who were part of the journey.\n\n#RathinamTechnicalCampus #RTC #RTCCoimbatore #RathinamGroup #LifeAtRathinam #Coimbatore",
      engagement: "Page Feed & Albums",
    },
    whatsapp: {
      account: "RTC Broadcast Device",
      handle: "Hosted OpenWA Gateway",
      caption:
        "*Official Campus Update*\n\nOur latest post is now live across Instagram, Facebook, LinkedIn, and YouTube! Tap the link to view the full story and share it with your department group.\n\n#RathinamTechnicalCampus #RTC #RTCCoimbatore #RathinamGroup #LifeAtRathinam #Coimbatore",
      engagement: "HTTPS Cloud Session",
    },
  };

  const copyCaption = () => {
    navigator.clipboard.writeText(previewContent[activeTab].caption);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col font-sans">
      {/* Sticky Header */}
      <header className="sticky top-0 z-50 border-b border-border bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
              <Layers size={16} />
            </div>
            <span className="whitespace-nowrap text-sm font-bold tracking-tight text-foreground">
              SocialSync <span className="ml-0.5 hidden rounded-md bg-accent px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-foreground sm:inline-block">AI</span>
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-xs font-medium text-muted-foreground">
            <a href="#preview" className="hover:text-foreground transition-colors">Preview</a>
            <a href="#features" className="hover:text-foreground transition-colors">Capabilities</a>
            <a href="#workflow" className="hover:text-foreground transition-colors">Workflow</a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              aria-label="Toggle appearance"
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <Link href="/login">
              <Button variant="ghost" size="sm" className="h-9 text-xs font-medium">Sign In</Button>
            </Link>
            <Link href="/dashboard">
              <Button size="sm" className="h-9 gap-1.5 text-xs font-semibold">
                <span>Open Studio</span>
                <ArrowRight size={13} />
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="mx-auto w-full max-w-6xl px-4 pt-12 pb-16 sm:px-8 sm:pt-16">
        <div className="workspace-hero px-6 py-14 sm:px-12 sm:py-20 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#d6f46e]">
            Official Multi-Channel Publishing · Rathinam Technical Campus
          </p>
          <h1 className="mx-auto mt-5 max-w-3xl text-4xl font-bold tracking-tight leading-[1.08] text-white sm:text-6xl">
            Publish once to every channel, automatically.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-sm leading-relaxed text-white/75 sm:text-base">
            Upload photos or videos once. Generate long, professional AI captions with official <span className="font-mono text-[#d6f46e]">#RathinamTechnicalCampus</span> hashtags, and dispatch to Instagram, Facebook, LinkedIn, YouTube, and cloud-hosted OpenWA WhatsApp.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link href="/dashboard/create-post" className="hero-accent-cta inline-flex h-11 items-center gap-2 rounded-xl px-6 text-sm font-semibold transition">
              <span>Create a Post</span>
              <ArrowRight size={16} />
            </Link>
            <Link href="/dashboard" className="inline-flex h-11 items-center rounded-xl border border-white/25 bg-white/5 px-6 text-sm font-medium text-white transition hover:bg-white/10">
              Open Workspace
            </Link>
          </div>

          <div id="channels" className="mt-12 flex flex-wrap items-center justify-center gap-2.5">
            {platforms.map((p) => (
              <div key={p.id} className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-medium text-white">
                <PlatformIcon platform={p.id} className="size-4" />
                <span>{p.name}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Interactive Composer Preview */}
      <section id="preview" className="mx-auto w-full max-w-6xl px-4 pb-20 sm:px-8">
        <div className="saas-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-3 sm:px-6">
            <span className="font-mono text-xs font-medium text-muted-foreground">live-composer-preview</span>
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-background p-1">
              {platforms.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveTab(p.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors",
                    activeTab === p.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <PlatformIcon platform={p.id} className="size-3.5" />
                  <span>{p.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-6 p-5 sm:p-8 lg:grid-cols-12 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">Long-Form Professional Caption</span>
                <span className="font-mono tabular-nums text-muted-foreground">{previewContent[activeTab].caption.length} chars</span>
              </div>
              <div className="min-h-[210px] whitespace-pre-wrap rounded-2xl border border-border bg-background p-4 text-sm leading-relaxed text-foreground">
                {previewContent[activeTab].caption}
              </div>
              <div className="flex items-center justify-between">
                <Button size="sm" variant="outline" onClick={copyCaption} className="gap-1.5 text-xs">
                  {copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  {copied ? "Copied" : "Copy caption"}
                </Button>
                <Link href="/dashboard/create-post" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
                  Open in studio <ArrowRight size={13} />
                </Link>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-2xl border border-border bg-muted/35 p-5 space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground font-bold text-sm">
                  R
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">{previewContent[activeTab].account}</p>
                  <p className="truncate text-xs text-muted-foreground">{previewContent[activeTab].handle}</p>
                </div>
              </div>
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground line-clamp-[7]">
                {previewContent[activeTab].caption}
              </p>
              <div className="flex items-center justify-between border-t border-border pt-3 text-[11px] font-medium text-muted-foreground">
                <span>{previewContent[activeTab].engagement}</span>
                <span className="text-emerald-700 dark:text-emerald-400">Auto-publish enabled</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Capabilities Grid */}
      <section id="features" className="border-t border-border bg-card/60 py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-8 space-y-10">
          <div className="max-w-xl space-y-2">
            <h2 className="text-3xl font-bold tracking-tight text-foreground">Built for dependable publishing</h2>
            <p className="text-sm text-muted-foreground">Every layer—from media encoding to OAuth refresh and OpenWA WhatsApp delivery—is engineered for cloud execution.</p>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="saas-card p-6 space-y-3">
                  <div className="flex size-10 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                    <Icon size={19} />
                  </div>
                  <h3 className="text-base font-semibold text-foreground">{f.title}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{f.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Three-Step Workflow */}
      <section id="workflow" className="border-t border-border py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-8 space-y-10">
          <div className="max-w-xl space-y-2">
            <h2 className="text-3xl font-bold tracking-tight text-foreground">Three simple steps</h2>
            <p className="text-sm text-muted-foreground">From raw campus photo or HD video to verified multi-platform release.</p>
          </div>
          <div className="grid gap-5 md:grid-cols-3">
            {[
              { n: "01", title: "Upload once", body: "Attach 1–10 photos or up to 150MB MP4/MOV/WebM video. Auto-formatting handles aspect ratios and YouTube slideshow conversion." },
              { n: "02", title: "AI drafts long copy", body: "Gemini & OpenAI inspect the actual visual content and write detailed professional captions paired with official RTC hashtags." },
              { n: "03", title: "Auto-publish in cloud", body: "The background worker and cloud scheduler dispatch Instagram, Facebook, LinkedIn, YouTube, and WhatsApp independently." },
            ].map((step) => (
              <div key={step.n} className="saas-card p-6 space-y-2.5">
                <span className="font-mono text-xs font-bold text-primary">{step.n}</span>
                <h3 className="text-lg font-semibold text-foreground">{step.title}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{step.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-auto border-t border-border py-8 px-4 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="font-bold text-foreground">SocialSync AI</span>
            <span>·</span>
            <span>Instagram · Facebook · LinkedIn · YouTube · OpenWA</span>
          </div>
          <div className="flex items-center gap-5">
            <Link href="/privacy" className="hover:text-foreground transition-colors">Privacy</Link>
            <Link href="/login" className="hover:text-foreground transition-colors">Sign In</Link>
            <Link href="/dashboard" className="font-semibold text-primary hover:underline">Dashboard</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
