import * as React from "react";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  Toaster as Sonner,
  toast as sonnerToast,
  type ExternalToast,
  type ToasterProps,
} from "sonner";
import { getInlineLang } from "@/components/ui/lang-region";
import type { Locale } from "@/i18n";

export function resolveDocumentLang(): Locale {
  if (typeof document !== "undefined" && document.documentElement.lang === "en-US") {
    return "en-US";
  }
  return "zh-CN";
}

export function formatToastMessage(
  message: React.ReactNode,
  documentLang: Locale = resolveDocumentLang(),
): React.ReactNode {
  if (typeof message !== "string") {
    return message;
  }
  const inlineLang = getInlineLang(message, documentLang);
  if (inlineLang) {
    return <span lang={inlineLang}>{message}</span>;
  }
  return message;
}

export function formatToastOptions(
  data?: ExternalToast,
  documentLang: Locale = resolveDocumentLang(),
): ExternalToast | undefined {
  if (!data || typeof data.description !== "string") {
    return data;
  }
  const formattedDesc = formatToastMessage(data.description, documentLang);
  if (formattedDesc === data.description) {
    return data;
  }
  return {
    ...data,
    description: formattedDesc,
  };
}

type ToastTitle = Parameters<typeof sonnerToast>[0];

function wrapToastTitle(
  message: ToastTitle,
  documentLang: Locale = resolveDocumentLang(),
): ToastTitle {
  if (typeof message === "string") {
    return formatToastMessage(message, documentLang);
  }
  return message;
}

const toast = Object.assign(
  (message: ToastTitle, data?: ExternalToast) =>
    sonnerToast(wrapToastTitle(message), formatToastOptions(data)),
  {
    success: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.success(wrapToastTitle(message), formatToastOptions(data)),
    error: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.error(wrapToastTitle(message), formatToastOptions(data)),
    info: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.info(wrapToastTitle(message), formatToastOptions(data)),
    warning: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.warning(wrapToastTitle(message), formatToastOptions(data)),
    loading: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.loading(wrapToastTitle(message), formatToastOptions(data)),
    message: (message: ToastTitle, data?: ExternalToast) =>
      sonnerToast.message(wrapToastTitle(message), formatToastOptions(data)),
    promise: sonnerToast.promise,
    custom: sonnerToast.custom,
    dismiss: sonnerToast.dismiss,
  },
);

const Toaster = ({ theme = "light", ...props }: ToasterProps) => {
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "0.5rem",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster, toast };
