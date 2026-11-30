import { type ReactNode, useEffect } from "react";
import { SiClose } from "@sargamicons/react/fill";

type BottomDialogProps = {
  isOpen: boolean;
  showClose: boolean;
  dismissible?: boolean;
  onClose: () => void;
  children: ReactNode;
};

export function BottomDialog({
  isOpen,
  showClose,
  dismissible = true,
  onClose,
  children,
}: BottomDialogProps) {
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissible) onClose();
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, dismissible, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={() => {
        if (dismissible) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full bottom-0 max-w-md rounded-xl bg-white p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {showClose && dismissible && (
          <div className="mb-4 flex items-center justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 min-w-11 grid place-items-center rounded-md hover:bg-olive-100"
              aria-label="Close modal"
            >
              <SiClose className="text-2xl" />
            </button>
          </div>
        )}
        <div>{children}</div>
      </div>
    </div>
  );
}
