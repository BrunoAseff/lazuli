import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";

import { HelpTip } from "@/components/help-tip.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/utils.ts";
import { LoadError } from "@/components/empty-state.tsx";

export const SettingsSectionHeader = ({ title }: { title: string }) => (
  <header className="mb-6">
    <h1 className="page-title">{title}</h1>
  </header>
);

export const SettingsSurface = ({
  action,
  children,
  className,
  help,
  meta,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** A "?" beside the title that opens this explanation, instead of a paragraph under it. */
  help?: { label: string; content: ReactNode };
  meta?: ReactNode;
  title?: string;
}) => (
  <section className={cn("surface-panel p-5 sm:p-6", className)}>
    {(title || meta || action) && (
      <header className="mb-2 flex flex-wrap items-start justify-between gap-x-5 gap-y-2">
        <div className="min-w-0">
          {title && (
            <div className="flex items-center gap-1">
              <h3 className="text-sm leading-snug font-semibold">{title}</h3>
              {help && <HelpTip label={help.label}>{help.content}</HelpTip>}
            </div>
          )}
          {meta && <div className="mt-1 text-sm text-muted-foreground">{meta}</div>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
    )}
    {children}
  </section>
);

/**
 * A labelled field with an optional action column. The column opens and closes with an animation
 * and the actions fade in and out, so editing a value never makes buttons pop in or the input
 * jump narrower in one frame.
 */
export const SettingsField = ({
  action,
  children,
  htmlFor,
  label,
  message,
}: {
  action?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
  label: string;
  message?: ReactNode;
}) => (
  <div
    className="settings-field grid gap-y-1.5 py-2 sm:items-start"
    data-action={action ? "" : undefined}
  >
    {htmlFor ? (
      <label className="pt-2 text-sm text-muted-foreground" htmlFor={htmlFor}>
        {label}
      </label>
    ) : (
      <p className="pt-2 text-sm text-muted-foreground">{label}</p>
    )}
    <div className="min-w-0">{children}</div>
    <div className="min-w-0 overflow-hidden">
      <AnimatePresence initial={false}>
        {action && (
          <motion.div
            animate={{ opacity: 1, x: 0 }}
            className="flex items-center gap-1.5 pt-1.5 sm:min-h-9 sm:justify-end sm:pt-0 sm:pl-3"
            exit={{ opacity: 0, x: 6 }}
            initial={{ opacity: 0, x: 6 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
          >
            {action}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    {message && (
      <div className="text-xs text-muted-foreground sm:col-span-2 sm:col-start-2 sm:min-h-4">
        {message}
      </div>
    )}
  </div>
);

export const SettingsActionRow = ({
  action,
  description,
  label,
}: {
  action?: ReactNode;
  description?: ReactNode;
  label: string;
}) => (
  <div className="grid gap-x-3 gap-y-2 py-2 sm:grid-cols-[4rem_minmax(0,1fr)_10rem] sm:items-center">
    <p className="text-sm text-muted-foreground">{label}</p>
    <div className="min-w-0 text-sm text-foreground">{description}</div>
    {action && <div className="justify-self-start sm:justify-self-end">{action}</div>}
  </div>
);

export const SettingsPreferenceRow = ({
  action,
  align = "start",
  children,
}: {
  action: ReactNode;
  align?: "end" | "start";
  children: ReactNode;
}) => (
  <div
    className={cn(
      "grid grid-cols-[minmax(0,1fr)_auto] gap-4 py-1 sm:grid-cols-[minmax(0,1fr)_10rem]",
      align === "end" ? "items-end sm:relative sm:block" : "items-start",
    )}
  >
    <div className={cn("min-w-0", align === "end" && "sm:pr-44")}>{children}</div>
    <div
      className={cn(
        "flex justify-start sm:justify-end",
        align === "end" ? "items-end sm:absolute sm:right-0 sm:bottom-1" : "items-start",
      )}
    >
      {action}
    </div>
  </div>
);

export const InlineFeedback = ({
  children,
  kind = "neutral",
}: {
  children: ReactNode;
  kind?: "error" | "neutral" | "success";
}) => (
  <p
    className={cn(
      "message-in text-sm",
      kind === "error" && "text-destructive",
      kind === "success" && "text-success",
      kind === "neutral" && "text-muted-foreground",
    )}
    role={kind === "error" ? "alert" : "status"}
  >
    {children}
  </p>
);

export const SettingsLoading = () => (
  <div className="space-y-6" aria-label="Carregando configurações" role="status">
    <Skeleton className="h-10 w-48" />
    <div className="surface-panel p-5 sm:p-6">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="mt-7 h-9 w-full" />
      <Skeleton className="mt-5 h-9 w-full" />
    </div>
  </div>
);

export const SettingsError = ({ onRetry }: { onRetry: () => void }) => (
  <LoadError onRetry={onRetry} title="Não foi possível carregar esta seção" />
);
