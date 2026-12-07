// en-CA formats as YYYY-MM-DD; Africa/Cairo gives the shop's calendar day, not the UTC day.
export const cairoDay = (d = new Date()): string => d.toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
