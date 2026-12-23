/*
 * Autocomplete parts of "Async Autocomplete", imported from 21st.dev.
 * Author: coss.com. Source: https://21st.dev/@coss.com/components/async-autocomplete (demo id 28514), retrieved 23 Dec 2026.
 * Licence: 21st.dev, owner's Pro licence.
 * Edits: shadcn colour tokens mapped to OUTLYY tokens; input height 48 px and rows 44 px to match the console fields;
 * unused parts (groups, rows, clear, trigger, separators, scroll area) left out; the list scrolls natively.
 */
"use client";

import type React from "react";
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { cn } from "@/lib/utils";

export const Autocomplete: typeof AutocompletePrimitive.Root = AutocompletePrimitive.Root;

export function AutocompleteInput({
  className,
  startAddon,
  ...props
}: AutocompletePrimitive.Input.Props & { startAddon?: React.ReactNode; ref?: React.Ref<HTMLInputElement> }) {
  return (
    <AutocompletePrimitive.InputGroup className="relative w-full text-ink-900 has-disabled:opacity-60" data-slot="autocomplete-input-group">
      {startAddon ? (
        <div aria-hidden="true" data-slot="autocomplete-start-addon" className="pointer-events-none absolute inset-y-0 start-0 z-10 flex items-center ps-3 text-ink-600 [&_svg]:size-4.5">
          {startAddon}
        </div>
      ) : null}
      <AutocompletePrimitive.Input
        data-slot="autocomplete-input"
        className={cn(
          "h-12 w-full min-w-0 rounded-[var(--radius-control)] border border-ink-300 bg-paper px-3 text-base text-ink-900 outline-none placeholder:text-ink-500",
          "focus-visible:border-ink-900 focus-visible:ring-[3px] focus-visible:ring-sun-500/40",
          startAddon && "ps-10",
          className,
        )}
        {...props}
      />
    </AutocompletePrimitive.InputGroup>
  );
}

export function AutocompletePopup({ className, children, sideOffset = 4, ...props }: AutocompletePrimitive.Popup.Props & { sideOffset?: number }) {
  return (
    <AutocompletePrimitive.Portal>
      <AutocompletePrimitive.Positioner align="start" side="bottom" sideOffset={sideOffset} className="z-50 select-none" data-slot="autocomplete-positioner">
        <AutocompletePrimitive.Popup
          data-slot="autocomplete-popup"
          className={cn(
            "flex max-h-[min(var(--available-height),23rem)] w-(--anchor-width) max-w-(--available-width) flex-col overflow-hidden rounded-[var(--radius-control)] border border-ink-200 bg-paper text-ink-900 shadow-[var(--shadow-pop)]",
            className,
          )}
          {...props}
        >
          {children}
        </AutocompletePrimitive.Popup>
      </AutocompletePrimitive.Positioner>
    </AutocompletePrimitive.Portal>
  );
}

export function AutocompleteItem({ className, children, ...props }: AutocompletePrimitive.Item.Props) {
  return (
    <AutocompletePrimitive.Item
      data-slot="autocomplete-item"
      className={cn(
        "flex min-h-11 cursor-default items-center rounded-lg px-3 py-2 text-[0.95rem] outline-none select-none data-disabled:pointer-events-none data-highlighted:bg-ink-100",
        className,
      )}
      {...props}
    >
      {children}
    </AutocompletePrimitive.Item>
  );
}

export function AutocompleteList({ className, ...props }: AutocompletePrimitive.List.Props) {
  return <AutocompletePrimitive.List data-slot="autocomplete-list" className={cn("min-h-0 overflow-y-auto overscroll-contain not-empty:p-1", className)} {...props} />;
}

export function AutocompleteStatus({ className, ...props }: AutocompletePrimitive.Status.Props) {
  return <AutocompletePrimitive.Status data-slot="autocomplete-status" className={cn("px-4 pt-2.5 pb-1 text-xs font-medium text-ink-600 empty:m-0 empty:p-0", className)} {...props} />;
}
