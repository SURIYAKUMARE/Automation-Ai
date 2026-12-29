"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Plus,
  Command,
  ChevronDown,
  Layers,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { workspaceNavigation } from "./navigation";

export function Sidebar({ close }: { close?: () => void }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const ToggleIcon = close ? X : collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = close ? "Close navigation" : collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      className={cn(
        "flex h-full flex-col bg-card text-foreground border-r border-border transition-all duration-200 select-none z-30",
        close ? "w-full" : collapsed ? "w-[68px]" : "w-60 xl:w-[248px]"
      )}
    >
      {/* Brand Header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-3.5">
        <Link
          href="/dashboard"
          onClick={close}
          className="flex min-w-0 items-center gap-2.5 group"
        >
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Layers size={16} className="transition-transform group-hover:scale-105" />
          </div>
          {!collapsed && (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate text-sm font-bold tracking-tight text-foreground">
                SocialSync
              </span>
              <span className="text-[10px] font-mono font-semibold text-accent-foreground bg-accent border border-primary/15 px-1.5 py-0.5 rounded-md leading-none">
                AI
              </span>
            </div>
          )}
        </Link>
        <button
          type="button"
          className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          aria-label={toggleLabel}
          onClick={close ?? (() => setCollapsed((v) => !v))}
        >
          <ToggleIcon size={15} />
        </button>
      </div>

      {/* Quick Action: New Post */}
      {!collapsed ? (
        <div className="p-3 pb-1.5">
          <Link
            href="/dashboard/create-post"
            onClick={close}
            className="flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-primary text-primary-foreground shadow-sm hover:brightness-110 active:scale-[0.99] transition-all text-xs font-semibold"
          >
            <Plus size={14} />
            <span>New Post</span>
          </Link>
        </div>
      ) : (
        <div className="p-2.5 pb-1.5 flex justify-center">
          <Link
            href="/dashboard/create-post"
            onClick={close}
            title="New Post"
            className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm hover:brightness-110 transition-all"
          >
            <Plus size={15} />
          </Link>
        </div>
      )}

      {/* Navigation Sections */}
      <nav aria-label="Workspace" className="min-h-0 grow space-y-3 overflow-y-auto px-2.5 py-2 custom-scrollbar">
        {workspaceNavigation.map((group) => (
          <div key={group.label} className="space-y-0.5">
            {!collapsed && (
              <p className="px-2.5 pb-0.5 text-[10px] font-semibold tracking-widest text-muted-foreground/80 uppercase">
                {group.label}
              </p>
            )}
            {group.links.map(({ label, url, icon: Icon }) => {
              const isActive = pathname === url;
              return (
                <Link
                  key={url}
                  href={url}
                  onClick={close}
                  title={collapsed ? label : undefined}
                  aria-label={collapsed ? label : undefined}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-xs transition-all font-medium relative",
                    collapsed && "justify-center px-0",
                    isActive
                      ? "bg-accent text-accent-foreground font-semibold"
                      : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                  )}
                >
                  {isActive && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-primary" />
                  )}
                  <Icon
                    size={14}
                    className={cn(
                      "shrink-0 transition-colors",
                      isActive ? "text-primary" : "text-muted-foreground"
                    )}
                  />
                  {!collapsed && <span className="truncate">{label}</span>}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      {!collapsed && (
        <div className="mx-2.5 mb-2.5 mt-1 shrink-0 rounded-xl border border-border bg-muted/50 px-3 py-2">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Auto Hashtags</p>
          <p className="mt-0.5 truncate font-mono text-[11px] font-medium text-foreground">#RathinamTechnicalCampus</p>
        </div>
      )}
    </aside>
  );
}
