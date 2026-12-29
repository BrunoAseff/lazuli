import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { HelpCircleIcon } from "@/components/icons.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils.ts";

/** Long enough to cross from the "?" to the explanation without it closing on the way. */
const CLOSE_DELAY = 150;

/**
 * A "?" beside a label that opens a short explanation: the rule stays at hand instead of a
 * paragraph on screen. It opens on hover with a mouse, and on a tap or click (a phone has no
 * hover), so it is a popover rather than a tooltip.
 */
export const HelpTip = ({
  children,
  className,
  label,
}: {
  children: ReactNode;
  /** Widens the popover when the explanation carries examples. */
  className?: string;
  label: string;
}) => {
  const [open, setOpen] = useState(false);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A click on a "?" that hover already opened must not close it under the pointer.
  const hovering = useRef(false);
  useEffect(() => () => clearTimeout(closing.current), []);
  const hover = {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      hovering.current = true;
      clearTimeout(closing.current);
      setOpen(true);
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      hovering.current = false;
      closing.current = setTimeout(() => setOpen(false), CLOSE_DELAY);
    },
  };
  return (
    <Popover
      onOpenChange={(next) => {
        if (next || !hovering.current) setOpen(next);
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button
          {...hover}
          aria-label={label}
          className="-my-1 text-muted-foreground hover:text-foreground"
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <HelpCircleIcon aria-hidden="true" className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        {...hover}
        align="start"
        className={cn("w-64 text-xs leading-relaxed text-muted-foreground", className)}
        // Opened by hover, focus stays where the person is working.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => setOpen(false)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
};
