export interface UiToast {
  readonly message: string;
  readonly variant?: "status" | "alert";
}

const notifications = new EventTarget();

export function showToast(toast: UiToast): void {
  notifications.dispatchEvent(new CustomEvent("toast", { detail: toast }));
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
