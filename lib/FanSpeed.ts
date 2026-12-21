/**
 * Mapping between Tasmota iFan speeds (FanSpeed 0-3) and Homey's system
 * `fan_speed` capability (number, 0-1).
 */

/** Highest Tasmota FanSpeed level (iFan02/iFan03/iFan04: off + 3 speeds). */
export const MAX_FAN_LEVEL = 3;

/** Named presets offered in the "Set fan speed to" Flow action. */
export const FAN_PRESETS: Record<string, number> = {
  off: 0, low: 1, medium: 2, high: 3,
};

/** Tasmota FanSpeed level (0-3) → Homey fan_speed (0, 0.33, 0.67, 1). */
export function levelToFanSpeed(level: number): number {
  const clamped = Math.min(MAX_FAN_LEVEL, Math.max(0, Math.round(level)));
  return Math.round((clamped / MAX_FAN_LEVEL) * 100) / 100;
}

/** Homey fan_speed (0-1) → nearest Tasmota FanSpeed level (0-3). */
export function fanSpeedToLevel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * MAX_FAN_LEVEL);
}

/**
 * Value stored by app versions that used a custom enum `fan_speed`
 * ('off' | 'low' | 'medium' | 'high'). Returns the matching Homey number,
 * or null if the value is not a legacy enum string.
 */
export function legacyFanSpeedToNumber(value: unknown): number | null {
  if (typeof value !== 'string' || !(value in FAN_PRESETS)) return null;
  return levelToFanSpeed(FAN_PRESETS[value]);
}
