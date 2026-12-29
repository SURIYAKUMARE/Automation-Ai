"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Application boundary error:", error);
  }, [error]);

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center px-4 py-12 font-sans">
      <div className="max-w-md w-full rounded-2xl border border-border bg-card p-8 text-center space-y-5 shadow-sm">
        <div className="mx-auto size-12 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center">
          <AlertTriangle className="size-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold tracking-tight">Something went wrong</h1>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {error.message || "An unexpected error occurred while rendering this view."}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" onClick={() => reset()} className="bg-primary hover:brightness-110 text-primary-foreground text-xs gap-1.5">
            <RotateCcw className="size-3.5" />
            <span>Try Again</span>
          </Button>
          <Button asChild size="sm" variant="outline" className="text-xs gap-1.5">
            <Link href="/">
              <Home className="size-3.5" />
              <span>Return Home</span>
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
