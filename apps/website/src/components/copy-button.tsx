import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { CheckIcon, CopyIcon } from "@/components/icons.tsx";
import { Button } from "@/components/ui/button.tsx";

const CONFIRMATION_MS = 1_800;

/**
 * Copies a value and confirms it on the button itself: the copy glyph steps back and a check draws
 * in, with the same spring as a checkbox. The label stays put, so nothing around it moves.
 */
export const CopyButton = ({ label = "Copiar", value }: { label?: string; value: string }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), CONFIRMATION_MS);
    } catch {
      toast.error("Não foi possível copiar. Selecione o texto e copie manualmente.");
    }
  };

  return (
    <Button onClick={() => void copy()} type="button" variant="outline">
      <span aria-hidden="true" className="copy-glyph" data-copied={copied ? "" : undefined}>
        <CopyIcon className="copy-glyph-copy" />
        <CheckIcon className="copy-glyph-check" />
      </span>
      {label}
      <span aria-live="polite" className="sr-only">
        {copied ? "Copiado" : ""}
      </span>
    </Button>
  );
};
