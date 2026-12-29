"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertCircle, RotateCcw, LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Dashboard error:", error);
  }, [error]);

  return (
    <div className="rounded-2xl border border-border bg-card p-8 max-w-lg mx-auto my-8 text-center space-y-4 shadow-xs">
      <div className="mx-auto size-11 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center">
        <AlertCircle className="size-5" />
      </div>
      <div className="space-y-1">
        <h2 className="text-base font-bold text-foreground">Workspace view could not load</h2>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {error.message || "A temporary issue interrupted this dashboard page. Your saved posts and connected accounts are safe."}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <Button size="sm" onClick={() => reset()} className="text-xs gap-1.5 bg-primary hover:brightness-110 text-primary-foreground">
          <RotateCcw className="size-3.5" />
          <span>Reload Section</span>
        </Button>
        <Button asChild size="sm" variant="outline" className="text-xs gap-1.5">
          <Link href="/dashboard">
            <LayoutGrid className="size-3.5" />
            <span>Go to Dashboard</span>
          </Link>
        </Button>
      </div>
    </div>
  );
}
