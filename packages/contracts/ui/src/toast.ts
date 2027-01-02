export interface UiToast {
  readonly id?: string;
  readonly message: string;
  readonly variant?: "status" | "alert";
  readonly placement?: "bottom-end" | "top-end";
}

const notifications = new EventTarget();

export function showToast(toast: UiToast): void {
  notifications.dispatchEvent(new CustomEvent("toast", { detail: toast }));
}

export function dismissToast(id?: string): void {
  notifications.dispatchEvent(new CustomEvent("toast-dismiss", { detail: id }));
}

export function subscribeToToasts(listener: (toast: UiToast) => void): () => void {
  const receive = (event: Event) => {
    listener((event as CustomEvent<UiToast>).detail);
  };
  notifications.addEventListener("toast", receive);
  return () => {
    notifications.removeEventListener("toast", receive);
  };
}

export function subscribeToToastDismiss(listener: (id: string | undefined) => void): () => void {
  const receive = (event: Event) => {
    listener((event as CustomEvent<string | undefined>).detail);
  };
  notifications.addEventListener("toast-dismiss", receive);
  return () => {
    notifications.removeEventListener("toast-dismiss", receive);
  };
}
