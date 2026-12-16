import type { FileEntry } from "./shared/types.js";

export class FileSearch {
  private entries: FileEntry[] = [];
  query = "";
  readonly selected = new Set<string>();

  get total(): number {
    return this.entries.length;
  }

  setEntries(entries: FileEntry[]): void {
    this.entries = entries;
    this.selected.clear();
  }
  setQuery(query: string): void {
    if (query !== this.query) this.selected.clear();
    this.query = query;
  }
  visible(): FileEntry[] {
    const query = this.query.trim().normalize("NFC").toLowerCase();
    return query
      ? this.entries.filter((entry) =>
          entry.name.normalize("NFC").toLowerCase().includes(query),
        )
      : this.entries;
  }
  selectAll(checked: boolean): void {
    this.selected.clear();
    if (checked)
      this.visible().forEach((entry) => this.selected.add(entry.path));
  }
  selectedEntries(): FileEntry[] {
    return this.visible().filter((entry) => this.selected.has(entry.path));
  }
}
