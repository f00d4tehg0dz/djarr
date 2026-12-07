import type { LanguagePack } from "../i18n.js";
import type { Settings } from "../settings.js";

export type Daypart = "overnight" | "morning" | "midday" | "afternoon" | "evening" | "late night";

export function localHour(now: Date, timezone: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(now);
  return Number(h);
}

export function daypart(hour: number): Daypart {
  if (hour < 5) return "overnight";
  if (hour < 10) return "morning";
  if (hour < 14) return "midday";
  if (hour < 18) return "afternoon";
  if (hour < 22) return "evening";
  return "late night";
}

export function spokenTime(now: Date, timezone: string, pack: LanguagePack): string {
  return new Intl.DateTimeFormat(pack.intl, { hour: "numeric", minute: "2-digit", timeZone: timezone }).format(now);
}

export function spokenDate(now: Date, timezone: string, pack: LanguagePack): string {
  return new Intl.DateTimeFormat(pack.intl, { weekday: "long", day: "numeric", month: "long", timeZone: timezone }).format(now);
}

export interface Weather {
  place: string;
  temperatureC: number;
  summary: string;
}

// WMO weather codes as used by Open-Meteo, in plain English; the brain
// translates them when it speaks another language.
const WMO: Record<number, string> = {
  0: "clear sky", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain", 65: "heavy rain",
  66: "freezing rain", 67: "heavy freezing rain", 71: "light snow", 73: "snow", 75: "heavy snow",
  77: "snow grains", 80: "rain showers", 81: "rain showers", 82: "violent rain showers",
  85: "snow showers", 86: "heavy snow showers", 95: "thunderstorms", 96: "thunderstorms with hail",
  99: "thunderstorms with heavy hail",
};

/** Current weather from Open-Meteo (free, no key). Cached for 15 minutes. */
export class WeatherService {
  private cached: { at: number; key: string; value: Weather | null } | null = null;
  constructor(private fetchImpl: typeof fetch = fetch) {}

  async current(location: Settings["station"]["location"]): Promise<Weather | null> {
    if (!location) return null;
    const key = `${location.latitude},${location.longitude}`;
    if (this.cached && this.cached.key === key && Date.now() - this.cached.at < 15 * 60_000) {
      return this.cached.value;
    }
    let value: Weather | null = null;
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${location.latitude}` +
        `&longitude=${location.longitude}&current=temperature_2m,weather_code`;
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const body = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
        if (body.current?.temperature_2m !== undefined) {
          value = {
            place: location.label,
            temperatureC: Math.round(body.current.temperature_2m),
            summary: WMO[body.current.weather_code ?? -1] ?? "changeable",
          };
        }
      }
    } catch {
      value = null;
    }
    this.cached = { at: Date.now(), key, value };
    return value;
  }
}
