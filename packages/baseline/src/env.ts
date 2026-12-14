// Environment configuration shared by the entry points. Every value is documented in deploy/baseline/README.md.

export function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`environment variable ${name} is required`);
  return v;
}

export function envInt(name: string, fallback?: number): number {
  const v = env(name, fallback === undefined ? undefined : String(fallback));
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got ${v}`);
  return n;
}

export function envBool(name: string, fallback: boolean): boolean {
  const v = env(name, String(fallback)).toLowerCase();
  if (v === "true" || v === "on" || v === "1") return true;
  if (v === "false" || v === "off" || v === "0") return false;
  throw new Error(`${name} must be true/false or on/off, got ${v}`);
}
