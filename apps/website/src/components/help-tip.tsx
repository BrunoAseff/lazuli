import type { ReactNode } from "react";

import { HelpCircleIcon } from "@/components/icons.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";

/**
 * A "?" beside a label that opens a short explanation: the rule stays one tap away instead of a
 * paragraph on screen. A popover, not a tooltip, so a tap opens it on a phone too.
 */
export const HelpTip = ({ children, label }: { children: ReactNode; label: string }) => (
  <Popover>
    <PopoverTrigger asChild>
      <Button
        aria-label={label}
        className="-my-1 text-muted-foreground hover:text-foreground"
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <HelpCircleIcon aria-hidden="true" className="size-3.5" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-64 text-xs leading-relaxed text-muted-foreground">
      {children}
    </PopoverContent>
  </Popover>
);
