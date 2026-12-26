"use client";

import React from "react";
import { cn } from "./primitives";

/* ==========================================================================
   Warm-Stone Editorial Skeleton Shimmer Primitives
   Eliminates harsh text loading flashes during screen recordings
   ========================================================================== */

export function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "rounded-[6px] bg-[var(--surface-stone)] relative overflow-hidden skeleton-shimmer",
        className
      )}
    />
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-4 animate-reveal" aria-label="作战总控台加载骨架屏">
      <SkeletonBlock className="h-12 w-full rounded-[10px]" />
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="rounded-[10px] border border-[var(--border-hairline)] bg-white p-4 space-y-2.5"
          >
            <SkeletonBlock className="h-3.5 w-28" />
            <SkeletonBlock className="h-7 w-24" />
            <SkeletonBlock className="h-3 w-40" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-7 space-y-4">
          <div className="rounded-[10px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
            <SkeletonBlock className="h-4 w-52" />
            <SkeletonBlock className="h-[252px] w-full rounded-[8px]" />
          </div>
          <div className="rounded-[10px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
            <SkeletonBlock className="h-4 w-48" />
            <SkeletonBlock className="h-[150px] w-full rounded-[8px]" />
          </div>
        </div>
        <div className="xl:col-span-5 space-y-4">
          <div className="rounded-[10px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
            <SkeletonBlock className="h-4 w-36" />
            {[0, 1, 2].map((i) => (
              <SkeletonBlock key={i} className="h-16 w-full rounded-[8px]" />
            ))}
          </div>
          <div className="rounded-[10px] border border-[var(--border-hairline)] bg-white p-4 space-y-3">
            <SkeletonBlock className="h-4 w-36" />
            {[0, 1, 2].map((i) => (
              <SkeletonBlock key={i} className="h-12 w-full rounded-[8px]" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function InboxSkeleton() {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 animate-reveal" aria-label="收件箱加载骨架屏">
      <div className="xl:col-span-4 rounded-[10px] border border-[var(--border-hairline)] bg-white p-3.5 space-y-2.5">
        <SkeletonBlock className="h-8 w-full" />
        {[0, 1, 2, 3, 4].map((i) => (
          <SkeletonBlock key={i} className="h-20 w-full rounded-[8px]" />
        ))}
      </div>
      <div className="xl:col-span-8 rounded-[10px] border border-[var(--border-hairline)] bg-white p-5 space-y-4">
        <SkeletonBlock className="h-14 w-full rounded-[8px]" />
        <SkeletonBlock className="h-32 w-full rounded-[8px]" />
        <SkeletonBlock className="h-44 w-full rounded-[8px]" />
      </div>
    </div>
  );
}
