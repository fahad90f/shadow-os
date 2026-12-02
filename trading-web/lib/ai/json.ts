// SPDX-License-Identifier: GPL-3.0-or-later
// JSON text as the desktop application writes it (QJsonDocument, Compact):
// object keys in sorted order, integers up to 2^53 as integers, every other
// number in the shorter of its decimal and exponent forms (the decimal one on
// a tie, the exponent with at least two digits: 1e-04), and non-finite
// numbers as null. The models get the same characters the desktop sends.
// Also the whitespace rules of QString (trimmed, simplified).

const TWO_53 = 2 ** 53;

export function qtNumber(value: number): string {
  if (!Number.isFinite(value)) return "null"; // as RFC 4627 has it, and Qt writes
  if (Number.isInteger(value) && Math.abs(value) <= TWO_53) return String(value === 0 ? 0 : value);
  // The shortest digits that read back as the same number, and where the
  // decimal point goes.
  const [mantissa, power] = Math.abs(value).toExponential().split("e");
  const digits = mantissa.replace(".", "");
  const exponent = Number(power);
  const point = exponent + 1;
  let decimal: string;
  if (point <= 0) decimal = "0." + "0".repeat(-point) + digits;
  else if (point >= digits.length) decimal = digits + "0".repeat(point - digits.length);
  else decimal = digits.slice(0, point) + "." + digits.slice(point);
  const scientific =
    digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") + "e" + (exponent < 0 ? "-" : "+")
    + String(Math.abs(exponent)).padStart(2, "0");
  return (value < 0 ? "-" : "") + (decimal.length <= scientific.length ? decimal : scientific);
}

// Compact JSON with Qt's key order and number format. Undefined members of an
// object are left out; undefined in an array is null.
export function qtJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  switch (typeof value) {
    case "number":
      return qtNumber(value);
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "bigint":
      return value.toString();
    case "object": {
      if (Array.isArray(value)) return "[" + value.map((item) => qtJson(item)).join(",") + "]";
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
      return "{" + keys.map((key) => JSON.stringify(key) + ":" + qtJson(record[key])).join(",") + "}";
    }
    default:
      return "null";
  }
}

// JSON text read as QJsonDocument::fromJson reads it, which is not quite
// JSON.parse: a number may end in a point or start with one ("1.", ".5"),
// raw control characters stand in strings, an unknown escape is the character
// itself ("\a" is "a", for ASCII only); a number that overflows or underflows
// to zero is an error, as is nesting deeper than 1024. The document must be
// an object or an array. Undefined when the text is not a document.
export function qtParseJson(text: string): unknown {
  const parser = new QtJsonParser(text);
  return parser.document();
}

class QtJsonParser {
  private i = 0;
  private depth = 0;
  constructor(private readonly s: string) {}

  document(): unknown {
    try {
      this.space();
      const c = this.s[this.i];
      if (c !== "{" && c !== "[") return undefined;
      const value = this.value();
      this.space();
      return this.i === this.s.length ? value : undefined; // garbage at the end
    } catch {
      return undefined;
    }
  }

  private fail(): never {
    throw new Error("json");
  }

  // JSON's four: space, tab, line feed, carriage return.
  private space(): void {
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") break;
      ++this.i;
    }
  }

  private value(): unknown {
    const c = this.s[this.i];
    if (c === undefined) this.fail();
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"') {
      ++this.i;
      return this.string();
    }
    if (c === "n") return this.literal("null", null);
    if (c === "t") return this.literal("true", true);
    if (c === "f") return this.literal("false", false);
    if (c === "," || c === "]" || c === "}") this.fail();
    return this.number(); // anything else is read as a number
  }

  private literal<T>(word: string, value: T): T {
    if (this.s.startsWith(word, this.i)) {
      this.i += word.length;
      return value;
    }
    return this.fail();
  }

  private enter(): void {
    if (++this.depth > 1024) this.fail();
  }

  private object(): Record<string, unknown> {
    this.enter();
    ++this.i; // {
    // No prototype: a key like "__proto__" is a member like any other.
    const out = Object.create(null) as Record<string, unknown>;
    this.space();
    if (this.s[this.i] === "}") {
      ++this.i;
      --this.depth;
      return out;
    }
    for (;;) {
      this.space();
      if (this.s[this.i] !== '"') this.fail();
      ++this.i;
      const key = this.string();
      this.space();
      if (this.s[this.i] !== ":") this.fail();
      ++this.i;
      this.space();
      out[key] = this.value(); // the last of equal keys stands
      this.space();
      const next = this.s[this.i++];
      if (next === "}") break;
      if (next !== ",") this.fail();
    }
    --this.depth;
    return out;
  }

  private array(): unknown[] {
    this.enter();
    ++this.i; // [
    const out: unknown[] = [];
    this.space();
    if (this.s[this.i] === "]") {
      ++this.i;
      --this.depth;
      return out;
    }
    for (;;) {
      this.space();
      out.push(this.value());
      this.space();
      const next = this.s[this.i++];
      if (next === "]") break;
      if (next !== ",") this.fail();
    }
    --this.depth;
    return out;
  }

  // After the opening quote.
  private string(): string {
    let out = "";
    for (;;) {
      if (this.i >= this.s.length) this.fail();
      const c = this.s[this.i++];
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      if (this.i >= this.s.length) this.fail();
      const e = this.s[this.i++];
      switch (e) {
        case "b": out += "\b"; break;
        case "f": out += "\f"; break;
        case "n": out += "\n"; break;
        case "r": out += "\r"; break;
        case "t": out += "\t"; break;
        case "u": {
          const hex = this.s.slice(this.i, this.i + 4);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) this.fail();
          out += String.fromCharCode(parseInt(hex, 16));
          this.i += 4;
          break;
        }
        default:
          if (e.charCodeAt(0) >= 0x80) this.fail(); // half a UTF-8 character in Qt's reading
          out += e; // '"', '\\', '/', and any other ASCII character as itself
      }
    }
  }

  private number(): number {
    const start = this.i;
    const digit = () => this.i < this.s.length && this.s[this.i] >= "0" && this.s[this.i] <= "9";
    if (this.s[this.i] === "-") ++this.i;
    if (this.s[this.i] === "0") ++this.i;
    else while (digit()) ++this.i;
    if (this.s[this.i] === ".") {
      ++this.i;
      while (digit()) ++this.i;
    }
    if (this.s[this.i] === "e" || this.s[this.i] === "E") {
      ++this.i;
      if (this.s[this.i] === "+" || this.s[this.i] === "-") ++this.i;
      while (digit()) ++this.i;
    }
    const text = this.s.slice(start, this.i);
    const parts = /^-?(\d*)(?:\.(\d*))?(?:[eE][+-]?(\d*))?$/.exec(text);
    if (!parts || (parts[1] === "" && (parts[2] ?? "") === "")) this.fail();
    if (/[eE]/.test(text) && !parts[3]) this.fail();
    const value = Number(text);
    if (!Number.isFinite(value)) this.fail(); // overflow
    if (value === 0 && /[1-9]/.test(parts[1] + (parts[2] ?? ""))) this.fail(); // underflow
    return value;
  }
}

// 10^k as glibc's std::pow(10, k) gives it: correctly rounded, but for the two
// exact ties in range that it rounds up.
function powerOfTen(k: number): number {
  if (k === 23) return 1.0000000000000001e23;
  if (k === 210) return 1.0000000000000001e210;
  return Number(`1e${k}`);
}

// std::round: halves away from zero.
function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

// Eight significant digits: enough for any price, short enough for a prompt.
// 0 for 0 and for a number that is not finite.
export function rounded(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  const scale = powerOfTen(7 - Math.floor(Math.log10(Math.abs(v))));
  return roundHalfAway(v * scale) / scale;
}

// rounded(v), or null (the JSON null) for a number that is not finite.
export function numberOrNull(v: number): number | null {
  return Number.isFinite(v) ? rounded(v) : null;
}

// QChar::isSpace: the Unicode separators and \t \n \v \f \r and U+0085.
const SPACE = "[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const EDGES = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
const RUNS = new RegExp(`${SPACE}+`, "g");

// QString::trimmed().
export function qtTrimmed(text: string): string {
  return text.replace(EDGES, "");
}

// QString::simplified(): trimmed, and every run of whitespace one space.
export function qtSimplified(text: string): string {
  return qtTrimmed(text).replace(RUNS, " ");
}
