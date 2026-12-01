import { cn } from "@/lib/utils"

/** Glass-style placeholder: translucent, blurred, with a soft moving highlight (neutral, not brand-colored). */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "glass-skeleton relative overflow-hidden rounded-md border backdrop-blur-md",
        "border-slate-300/70 bg-slate-400/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_2px_6px_rgba(15,23,42,0.08)]",
        "dark:border-white/15 dark:bg-white/[0.10] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
