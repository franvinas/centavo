"use client";

import { parseDateOnly } from "@/lib/date-only";
import * as React from "react";
import { CalendarIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { es } from "react-day-picker/locale";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { LazyCalendar, preloadCalendar } from "@/components/ui/lazy-calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

const rdpLocales: Record<string, object> = { es };

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** Hide the leading calendar icon when the caller already shows one. */
  showIcon?: boolean;
  ariaLabel?: string;
}

export function DatePicker({
  value,
  onChange,
  placeholder,
  className,
  showIcon = true,
  ariaLabel,
}: DatePickerProps) {
  const locale = useLocale();
  const t = useTranslations("common");
  const [open, setOpen] = React.useState(false);

  // Parse ISO date string (YYYY-MM-DD) to Date in local timezone
  const selected = React.useMemo(() => {
    if (!parseDateOnly(value)) return undefined;
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }, [value]);

  const formatted = React.useMemo(() => {
    if (!selected) return null;
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(selected);
  }, [selected, locale]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          onPointerEnter={preloadCalendar}
          onFocus={preloadCalendar}
          variant="outline"
          aria-label={ariaLabel}
          className={cn(
            "w-full min-w-0 shrink justify-start text-left font-normal",
            !value && "text-muted-foreground",
            className,
          )}
        >
          {showIcon && <CalendarIcon className="mr-2 size-4" />}
          {formatted ?? <span>{placeholder ?? t("pickDate")}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto rounded-2xl p-0"
        align="start"
        collisionPadding={16}
      >
        <LazyCalendar
          mode="single"
          selected={selected}
          onSelect={(day) => {
            if (day) {
              const iso = [
                day.getFullYear(),
                String(day.getMonth() + 1).padStart(2, "0"),
                String(day.getDate()).padStart(2, "0"),
              ].join("-");
              onChange(iso);
            }
            setOpen(false);
          }}
          locale={rdpLocales[locale]}
          defaultMonth={selected}
        />
      </PopoverContent>
    </Popover>
  );
}
