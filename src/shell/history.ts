/** The lines typed so far, walked with the up and down arrow keys. */
export class History {
  private readonly entries: string[] = [];
  /** Position in `entries`; one past the end means "the line being typed". */
  private index = 0;
  private draft = '';

  /** Records a line that was run. Blank lines and immediate repeats are skipped. */
  add(line: string): void {
    if (line.trim() !== '' && line !== this.entries[this.entries.length - 1]) {
      this.entries.push(line);
    }
    this.index = this.entries.length;
    this.draft = '';
  }

  /** The line before the one shown. `current` is what the input holds right now. */
  previous(current: string): string {
    if (this.index === this.entries.length) this.draft = current;
    if (this.index > 0) this.index--;
    return this.entries[this.index] ?? current;
  }

  /** The line after the one shown; past the newest it returns what was being typed. */
  next(current: string): string {
    if (this.index === this.entries.length) return current;
    this.index++;
    return this.entries[this.index] ?? this.draft;
  }
}
