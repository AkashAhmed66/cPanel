/** Replaces secret values in log text. Multi-line secrets are masked line by line, because logs are processed line by line. */
export class Masker {
  private values: string[] = [];
  constructor(secrets: Iterable<string> = []) { for (const s of secrets) this.add(s); }
  add(secret: string) {
    for (const piece of secret.split(/\r?\n/)) {
      const v = piece.trim();
      if (v.length >= 3 && !this.values.includes(v)) this.values.push(v);
    }
    this.values.sort((a, b) => b.length - a.length); // longest first, so a secret that contains another is hidden whole
  }
  mask(text: string): string {
    let out = text;
    for (const v of this.values) if (out.includes(v)) out = out.split(v).join('***');
    return out;
  }
  get size() { return this.values.length; }
}
