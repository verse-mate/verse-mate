export const focusSection = () =>
  document.getElementById("main")?.focus({ preventScroll: true });

export const nothingHasFocus = () =>
  !document.activeElement || document.activeElement === document.body;
