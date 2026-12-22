/**
 * Constructs MQTT topics from Tasmota discovery config fields.
 *
 * Full topic template (`ft`) uses placeholders:
 *   %prefix%   → tp[prefixIndex]
 *   %topic%    → t
 *   %hostname% → hn
 *   %id%       → the full 12-character MAC (NetworkUniqueId)
 *
 * Follows GetTopic_P in tasmota/tasmota_support/support_tasmota.ino (v16.1.0).
 */

export interface TopicParts {
  /** Full topic template, e.g. "%prefix%/%topic%/" */
  ft: string;
  /** Prefix list: [cmnd, stat, tele] */
  tp: [string, string, string];
  /** Device topic slug */
  t: string;
  /** Hostname (optional, for %hostname% replacement) */
  hn?: string;
  /** MAC address (for %id%: the whole MAC, without colons) */
  mac?: string;
}

export const PREFIX_CMND = 0;
export const PREFIX_STAT = 1;
export const PREFIX_TELE = 2;

/**
 * Build an MQTT topic for a given prefix index and command.
 *
 * @example
 * buildTopic({ ft: '%prefix%/%topic%/', tp: ['cmnd','stat','tele'], t: 'my_light' }, 0, 'POWER')
 * // → 'cmnd/my_light/POWER'
 */
/**
 * Make a value safe inside a topic the app publishes or subscribes to: MQTT
 * wildcards (+, #) and null bytes become `_`, as the firmware does for +, #
 * and spaces (MakeValidMqtt, xdrv_02_9_mqtt.ino). `/` is kept: Tasmota allows
 * it in the Topic and prefixes (e.g. `home/stat`), and it only adds levels (#99).
 */
function sanitizeTopicLevels(value: string): string {
  return value.replace(/[+#\0]/g, '_');
}

/** The same for a value that must stay a single level (hostname, MAC, command) */
function sanitizeTopicSegment(value: string): string {
  return value.replace(/[/+#\0]/g, '_');
}

export function buildTopic(parts: TopicParts, prefixIndex: number, command: string): string {
  let topic = parts.ft;
  // Tasmota needs the prefix in command topics (to avoid loops), so it adds it
  // when the FullTopic has none
  if (prefixIndex === PREFIX_CMND && !topic.includes('%prefix%')) topic += '/%prefix%';
  topic = topic.replaceAll('%prefix%', sanitizeTopicLevels(parts.tp[prefixIndex]));
  topic = topic.replaceAll('%topic%', sanitizeTopicLevels(parts.t));
  if (parts.hn != null) {
    topic = topic.replaceAll('%hostname%', sanitizeTopicSegment(parts.hn));
  }
  if (parts.mac != null) {
    topic = topic.replaceAll('%id%', sanitizeTopicSegment(parts.mac.replace(/:/g, '')));
  }
  topic = topic.replaceAll('#', '').replaceAll('//', '/');
  if (!topic.endsWith('/')) topic += '/';
  return topic + sanitizeTopicSegment(command);
}

/**
 * The topic a device publishes under for a prefix, up to and including the
 * last slash: `stat/my_light/` for the default FullTopic. Each message is this
 * plus one level (RESULT, STATE, LWT, POWER1 ...).
 */
export function buildBaseTopic(parts: TopicParts, prefixIndex: number): string {
  return buildTopic(parts, prefixIndex, '');
}

/**
 * Build the LWT (Last Will and Testament) topic for a device.
 * LWT is published on the tele prefix with suffix "LWT".
 */
export function buildLwtTopic(parts: TopicParts): string {
  return buildTopic(parts, PREFIX_TELE, 'LWT');
}
