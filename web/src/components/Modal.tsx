/** 浮层基础:遮罩 + 面板的公共行为(Esc 关闭、锁滚动、打开时聚焦),以及居中弹窗与二次确认框。 */

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { IconCircleAlert, IconX } from "./icons";
import { Button } from "./ui";

/**
 * 浮层打开时:锁住页面滚动、Esc 关闭、把焦点移到面板里;关闭时恢复。
 * 面板用 tabIndex=-1 以便接收焦点,内部第一个控件仍可用 Tab 到达。
 */
export function useDialogBehavior(
  open: boolean,
  onClose: () => void,
  panelRef: RefObject<HTMLElement | null>,
) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => panelRef.current?.focus(), 30);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, panelRef]);
}

/** 遮罩:点击关闭 */
function Scrim({ onClick, zIndex }: { onClick: () => void; zIndex: string }) {
  return (
    <div
      aria-hidden="true"
      onClick={onClick}
      className={cn("fixed inset-0 bg-scrim animate-fade-in motion-reduce:animate-none", zIndex)}
    />
  );
}

/** 居中弹窗:标题 + 说明 + 可滚动正文 + 底部按钮。经 portal 挂到 body,不受父级 overflow 裁切。 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** md ≈ 640px(表单)/ lg ≈ 880px(导入、长表单) */
  size?: "md" | "lg";
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogBehavior(open, onClose, panelRef);
  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <Scrim onClick={onClose} zIndex="z-50" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : "对话框"}
        tabIndex={-1}
        className={cn(
          "relative z-50 flex max-h-[92dvh] w-full flex-col rounded-t-xl border border-line bg-surface shadow-pop outline-none animate-slide-up motion-reduce:animate-none sm:rounded-xl",
          size === "md" ? "sm:max-w-[640px]" : "sm:max-w-[880px]",
        )}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-fg">{title}</h2>
            {description && <p className="mt-0.5 text-xs leading-5 text-fg-3">{description}</p>}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭" className="-mr-2 -mt-1 h-7 w-7 px-0">
            <IconX size={16} />
          </Button>
        </header>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>}
        {footer && (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** 二次确认框:危险操作用红色标题图标与红色确认按钮 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = "确认",
  danger = true,
  busy = false,
  error,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={busy}
            autoFocus
          >
            {busy ? "处理中…" : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <div
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-full",
            danger ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent",
          )}
        >
          <IconCircleAlert size={18} />
        </div>
        <div className="min-w-0 text-sm leading-6 text-fg-2">
          <p>{message}</p>
          {error && (
            <p role="alert" className="mt-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
