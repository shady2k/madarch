// Never serialize arbitrary keys, text, callback arguments, children, or nested data.
const flags = ["disabled", "readOnly", "hidden", "fit", "wrap", "decorative", "shellSearch"] as const;
const enums = {
  variant: ["default", "outline", "ghost", "link", "nav", "solid", "neutral", "chrome"],
  size: ["default", "sm", "content", "icon", "icon-sm"],
  type: ["button", "submit", "reset", "text", "search", "email", "password", "number", "url", "tel", "checkbox"],
};

export function safeInspectionProps(props: Readonly<Record<string, unknown>>): string {
  const safe: Record<string, boolean | string> = {};
  for (const key of flags) {
    const value = props[key];
    if (typeof value === "boolean") safe[key] = value;
  }
  for (const [key, allowed] of Object.entries(enums)) {
    const value = props[key];
    if (typeof value === "string" && allowed.includes(value)) safe[key] = value;
  }
  return JSON.stringify(safe);
}
