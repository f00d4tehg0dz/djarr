/**
 * Subscription stub.
 *
 * djarr is complete and free when self-hosted. A future hosted offering
 * (a metered brain, a managed station) will plug in here. Until then every
 * entitlement is granted and the hosted features report "not available".
 */

export type Feature = "ai_dj" | "requests" | "multiple_stations" | "premium_voices" | "hosted_brain";

export interface Plan {
  id: string;
  name: string;
  features: Feature[];
}

export const SELF_HOSTED: Plan = {
  id: "self-hosted",
  name: "Self-hosted",
  features: ["ai_dj", "requests", "multiple_stations", "premium_voices"],
};

export interface Billing {
  plan(): Plan;
  can(feature: Feature): boolean;
  hostedBrainAvailable(): boolean;
}

export const selfHostedBilling: Billing = {
  plan: () => SELF_HOSTED,
  can: (feature) => feature !== "hosted_brain",
  hostedBrainAvailable: () => false,
};
