/** Client-generated ids (server accepts [A-Za-z0-9_-]{8,64}); an offline replay of a create is then a no-op. */
export function newId(prefix = "fe"): string {
  const rand = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 8)).join("");
  return `${prefix}_${Date.now().toString(36)}${rand}`.slice(0, 64);
}
