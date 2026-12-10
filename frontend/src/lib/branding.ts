export function replaceName(template: string, name: string): string {
  return template.replaceAll("$name", name || "主播");
}
