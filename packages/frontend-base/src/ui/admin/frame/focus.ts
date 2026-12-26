export const focusSection = () =>
  document.getElementById("main")?.focus({ preventScroll: true });

export const nothingHasFocus = () =>
  !document.activeElement || document.activeElement === document.body;

export function whileFocusStays() {
  const pressed = document.activeElement;
  return (move: () => void) => {
    if (nothingHasFocus() || document.activeElement === pressed) move();
  };
}
