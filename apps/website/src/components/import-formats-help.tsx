import { HelpTip } from "@/components/help-tip.tsx";

export type ImportFormat = { name: string; rule: string; example: string };

/** The "?" beside an import dialog's title: each accepted format, its rule and a short example. */
export const ImportFormatsHelp = ({ formats }: { formats: ImportFormat[] }) => (
  <HelpTip className="w-80" label="Formatos aceitos">
    <span className="grid gap-3">
      {formats.map(({ example, name, rule }) => (
        <span className="grid gap-1" key={name}>
          <span>
            <strong className="font-medium text-foreground">{name}:</strong> {rule}
          </span>
          <code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap text-foreground">
            {example}
          </code>
        </span>
      ))}
    </span>
  </HelpTip>
);
