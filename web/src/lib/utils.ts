import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const INTERACTIVE_SELECTOR =
  'button, a[href], input, select, textarea, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';

export function isInteractiveTarget(
  target: EventTarget | null,
  currentTarget?: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) return false;
  const match = target.closest(INTERACTIVE_SELECTOR);
  if (!match) return false;
  if (currentTarget instanceof Element && match === currentTarget) return false;
  return true;
}
