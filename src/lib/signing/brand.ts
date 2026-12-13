import type { WebsiteConfig } from "../websiteConfig";
import type { BrandKey } from "./contract";
export type SigningBrand = {
    key: BrandKey;
    name: string;
    logo: string;
    supportEmail: string;
    tokens: Record<string, string>;
};
export const signingLocations = { oecher: "NPhuVMAaBPQz6OhIPpkj", tarivia: "uGJsQ3CWvFTraTfrRgjC", demo: "o7sfhB3zwaPeETe5HxqN" } as const;
export const oecherV1SigningLocation = "uuDEvEGcyd3mMiKWKH4Z";
export function signingBrandKey(location: string): BrandKey | null { if (location === oecherV1SigningLocation) return "oecher"; return Object.entries(signingLocations).find(([, v]) => v === location)?.[0] as BrandKey ?? null; }
const names = { tarivia: "Tarivia", oecher: "Öcher Strom", demo: "DEMO", ehiogie: "Ehiogie" };
/** Existing canonical public configuration styles the view, never authorizes an order. */
export function resolveSigningBrand(key: BrandKey, config: WebsiteConfig, locationId?: string): SigningBrand | null {
    if (key === "ehiogie" || (locationId !== signingLocations[key] && !(key === "oecher" && locationId === oecherV1SigningLocation)))
        return null;
    const b = config.content.brand as Record<string, unknown> | undefined, l = config.content.legal as Record<string, unknown> | undefined, a = config.design.assets as Record<string, unknown> | undefined, c = config.design.colors as Record<string, unknown> | undefined;
    if (b?.name !== names[key] || l?.ready !== true || typeof a?.logo_header !== "string" || !a.logo_header || typeof b.contact_email !== "string" || !/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/.test(b.contact_email) || !c || !Object.keys(c).length)
        return null;
    const tokens: Record<string, string> = {};
    for (const [name, source] of [["--primary", "primary"], ["--background", "background"], ["--foreground", "text"]]) {
        const color = c[source];
        if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))
            return null;
        const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, light = (max + min) / 2;
        let hue = 0;
        if (delta)
            hue = (max === r ? (g - b) / delta + (g < b ? 6 : 0) : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60;
        const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
        tokens[name] = `${hue} ${saturation * 100}% ${light * 100}%`;
    }
    return { key, name: b.name as string, logo: a.logo_header, supportEmail: b.contact_email, tokens };
}
