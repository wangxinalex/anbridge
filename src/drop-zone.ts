export function bindDropZone(
  zone: HTMLElement,
  page: EventTarget,
  canDrop: () => boolean,
  onDrop: (files: File[]) => void,
): void {
  const isFileDrag = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types || []).includes("Files");
  const clear = () => zone.classList.remove("drag-over");
  page.addEventListener("dragover", (event) => event.preventDefault());
  page.addEventListener("drop", (event) => {
    event.preventDefault();
    clear();
  });
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!isFileDrag(event) || !canDrop()) {
      clear();
      return;
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    zone.classList.add("drag-over");
  });
  zone.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget || !zone.contains(event.relatedTarget as Node))
      clear();
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    clear();
    if (!canDrop() || !isFileDrag(event)) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length) onDrop(files);
  });
}
