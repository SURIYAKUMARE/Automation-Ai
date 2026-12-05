import Link from "next/link";
import { ArrowLeft, Layers, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center px-4 py-12 font-sans">
      <div className="max-w-md w-full text-center space-y-5 rounded-2xl border border-border bg-card p-8 shadow-sm">
        <div className="mx-auto size-12 rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
          <SearchX className="size-6" />
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-mono uppercase tracking-wider text-muted-foreground">404 • Page Not Found</p>
          <h1 className="text-xl font-bold tracking-tight">We couldn&apos;t find that page</h1>
          <p className="text-xs text-muted-foreground leading-relaxed">
            The route you opened may have moved or no longer exists. Jump back to your publishing workspace or homepage.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button asChild size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs gap-1.5">
            <Link href="/dashboard">
              <Layers className="size-3.5" />
              <span>Open Workspace</span>
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline" className="text-xs gap-1.5">
            <Link href="/">
              <ArrowLeft className="size-3.5" />
              <span>Back Home</span>
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
