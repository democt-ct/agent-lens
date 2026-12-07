/** 右侧轻抽屉:遮罩 + 从右滑入的面板(标题 / 可滚动正文 / 底部按钮)。 */

import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { IconX } from "./icons";
import { Button } from "./ui";
import { useDialogBehavior } from "./Modal";

export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = "default",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** default ≈ 480px(转成评测用例);wide ≈ 960px(长表单) */
  width?: "default" | "wide";
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogBehavior(open, onClose, panelRef);
  if (!open) return null;

  return createPortal(
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-scrim animate-fade-in motion-reduce:animate-none"
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : "抽屉"}
        tabIndex={-1}
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-line-strong bg-surface shadow-pop outline-none animate-slide-right motion-reduce:animate-none",
          width === "default" ? "sm:max-w-[480px]" : "sm:max-w-[960px]",
        )}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-fg">{title}</h2>
            {description && <p className="mt-0.5 text-xs leading-5 text-fg-3">{description}</p>}
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="-mr-2 -mt-1 h-7 w-7 px-0"
          >
            <IconX size={16} />
          </Button>
        </header>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>}
        {footer && (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-2/60 px-5 py-3">
            {footer}
          </footer>
        )}
      </aside>
    </>,
    document.body,
  );
}
