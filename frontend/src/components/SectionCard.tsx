import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";

interface Props {
  /** Shown inside the disclosure button, so keep it free of links and buttons. */
  title: React.ReactNode;
  children: React.ReactNode;
  items?: unknown[];
  emptyMessage?: React.ReactNode;
  defaultOpen?: boolean;
}

export default function SectionCard({
  title,
  children,
  items,
  emptyMessage,
  defaultOpen = false,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const isEmpty = Array.isArray(items) && items.length === 0;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full">
      <Card>
        <CardHeader>
          {/* The whole heading is the disclosure button, so it is named after
              the section and reports its state through aria-expanded (#11625). */}
          <CardTitle className="w-full">
            <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left">
              <span>{title}</span>
              <span aria-hidden="true" className="text-sm">
                {open ? "−" : "+"}
              </span>
            </CollapsibleTrigger>
          </CardTitle>
        </CardHeader>
        <CollapsibleContent>
          <CardContent>
            {children}
            {isEmpty && (
              <p className="mt-2 text-sm text-muted-foreground">{emptyMessage === undefined ? t("sectionCard.noItems") : emptyMessage}</p>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
