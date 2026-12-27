// Treat other Kotlin expressions as opaque, including comments and strings.
function velocitySettings(source: string) {
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|\b(?:foresightConfig\.)?maxVelocityConstraint(?:\s+at\s+|\.at\(\s*)(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:\s*\))?(?=[ \t]*(?:[;})\r\n]|\/\/|\/\*|$))/g;
  return [...source.matchAll(tokens)].filter(match => match[1]);
}

export function velocityConstraint(source?: string) {
  if (!source) return undefined;
  const value = Number(velocitySettings(source).at(-1)?.[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function setVelocityConstraint(source = "", value?: number) {
  const settings = velocitySettings(source);
  const last = settings.at(-1);
  if (value !== undefined) {
    const number = Number.isInteger(value) ? value.toFixed(1) : String(value);
    if (!last) return source + ".modifiers { maxVelocityConstraint at " + number + " }";
    const start = last.index! + last[0].indexOf(last[1]);
    return source.slice(0, start) + number + source.slice(start + last[1].length);
  }
  for (const match of settings.reverse()) {
    const start = match.index!;
    const end = start + match[0].length;
    const before = source.slice(0, start);
    const after = source.slice(end);
    const block = before.match(/\.\s*modifiers\s*[{(]\s*$/);
    const close = after.match(/^\s*[})]/);
    source = block && close
      ? before.slice(0, block.index) + after.slice(close[0].length)
      : before + after.replace(/^[ \t]*;?/, "");
  }
  return source || undefined;
}
